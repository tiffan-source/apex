import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { NgZone, provideZoneChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { Subscription } from 'rxjs';
import { fakeStreamFetch } from '../../testing/fake-stream-fetch';
import { API_URL } from './api.config';
import { ApiSession, REFRESH_MARGIN_MS, SESSION_STORAGE_KEY, type StoredSession } from './api-session';
import type { ApiUser } from './api.models';
import {
  ApiEventStream,
  STREAM_FETCH,
  STREAM_IDLE_MS,
  STREAM_MAX_LINE_LENGTH,
  STREAM_MAX_RETRY_MS,
  STREAM_MIN_RETRY_MS,
  STREAM_RETRY_MS,
  type ServerSentEvent,
  type StreamNotice,
  eventStreamParser,
} from './event-stream';

/*
 * Les flux d'événements de l'API : la lecture d'un flux `text/event-stream` au fil de l'eau, puis le flux suivi
 * pour la personne connectée (son jeton, sa reconnexion, ce qui le termine).
 */

describe('eventStreamParser', () => {
  /** Ce que la lecture de `chunks` rend : les événements, les délais de reconnexion, les commentaires. */
  function read(...chunks: string[]) {
    const events: ServerSentEvent[] = [];
    const retries: number[] = [];
    const comments: string[] = [];
    const parser = eventStreamParser({
      event: (event) => events.push(event),
      retry: (milliseconds) => retries.push(milliseconds),
      comment: (text) => comments.push(text),
    });
    for (const chunk of chunks) parser.feed(chunk);
    return { events, retries, comments };
  }

  it('lit un événement : son nom, son id, ses données', () => {
    expect(read('event: turn.succeeded\nid: e1\ndata: {"replyMessageId":"m9"}\n\n').events).toEqual([
      { event: 'turn.succeeded', id: 'e1', data: '{"replyMessageId":"m9"}' },
    ]);
  });

  it('lit ce que le serveur écrit à l’ouverture et entre deux événements : un délai, des commentaires, aucun événement', () => {
    const { events, retries, comments } = read(': open\nretry: 3000\n\n', ': ping\n\n');
    expect(events).toEqual([]);
    expect(retries).toEqual([3000]);
    expect(comments).toEqual(['open', 'ping']);
  });

  it('sans nom, l’événement s’appelle « message » ; sans id, il n’en a pas', () => {
    expect(read('data: bonjour\n\n').events).toEqual([{ event: 'message', id: null, data: 'bonjour' }]);
  });

  it('joint les lignes de données, et n’ôte qu’un espace après les deux-points', () => {
    expect(read('data: un\ndata:  deux\ndata:trois\ndata\n\n').events).toEqual([{ event: 'message', id: null, data: 'un\n deux\ntrois\n' }]);
  });

  it('n’annonce rien pour un bloc sans donnée, mais garde son id pour la suite', () => {
    const { events } = read('id: e1\nevent: vide\n\n', 'data: suite\n\n', 'id: e2\ndata: après\n\n', 'data: encore\n\n');
    expect(events).toEqual([
      { event: 'message', id: 'e1', data: 'suite' },
      { event: 'message', id: 'e2', data: 'après' },
      { event: 'message', id: 'e2', data: 'encore' },
    ]);
  });

  it('le nom d’un événement ne vaut que pour lui', () => {
    const { events } = read('event: a\ndata: 1\n\ndata: 2\n\n');
    expect(events.map((event) => event.event)).toEqual(['a', 'message']);
  });

  it('accepte les fins de ligne LF, CRLF et CR', () => {
    const expected = [{ event: 'a', id: null, data: '1' }, { event: 'b', id: null, data: '2' }];
    expect(read('event: a\ndata: 1\n\nevent: b\ndata: 2\n\n').events).toEqual(expected);
    expect(read('event: a\r\ndata: 1\r\n\r\nevent: b\r\ndata: 2\r\n\r\n').events).toEqual(expected);
    expect(read('event: a\rdata: 1\r\revent: b\rdata: 2\r\r').events).toEqual(expected);
  });

  it('un morceau peut s’arrêter n’importe où : lettre par lettre, le flux se lit pareil', () => {
    const stream = ': open\r\nretry: 3000\r\n\r\nevent: turn.succeeded\r\nid: e1\r\ndata: {"replyMessageId":"m9"}\r\n\r\n: ping\n\ndata: fin\n\n';
    const whole = read(stream);
    const byLetter = read(...stream);
    expect(byLetter).toEqual(whole);
    expect(whole.events).toEqual([
      { event: 'turn.succeeded', id: 'e1', data: '{"replyMessageId":"m9"}' },
      { event: 'message', id: 'e1', data: 'fin' },
    ]);
    expect(whole.retries).toEqual([3000]);
    expect(whole.comments).toEqual(['open', 'ping']);
  });

  it('un CR en fin de morceau et un LF au début du suivant ne font qu’une fin de ligne', () => {
    // Sinon le LF clorait l'événement avant sa deuxième ligne de données.
    expect(read('data: un\r', '\ndata: deux\r', '\n\r', '\n').events).toEqual([{ event: 'message', id: null, data: 'un\ndeux' }]);
    // Un CR seul reste une fin de ligne : le morceau suivant commence une nouvelle ligne.
    expect(read('data: un\r', 'data: deux\r', '\r').events).toEqual([{ event: 'message', id: null, data: 'un\ndeux' }]);
  });

  it('attend la ligne vide pour annoncer un événement', () => {
    const events: ServerSentEvent[] = [];
    const parser = eventStreamParser({ event: (event) => events.push(event) });
    parser.feed('event: a\ndata: 1\n');
    expect(events).toEqual([]);
    parser.feed('\n');
    expect(events).toHaveLength(1);
  });

  it('ignore la marque d’ordre des octets en tête de flux, et seulement là', () => {
    expect(read('\uFEFFdata: 1\n\n').events).toEqual([{ event: 'message', id: null, data: '1' }]);
    expect(read('data: 1\n\n', '\uFEFFdata: 2\n\n').events).toHaveLength(1);
  });

  it('ignore un délai qui n’est pas un nombre, un id qui porte un caractère nul, un champ inconnu', () => {
    const { events, retries } = read('retry: bientôt\nretry: -1\nretry: 1.5\nretry: 2500\nid: a\0b\nautre: chose\nsans-deux-points\ndata: 1\n\n');
    expect(retries).toEqual([2500]);
    expect(events).toEqual([{ event: 'message', id: null, data: '1' }]);
  });

  it('lit sans les gestionnaires facultatifs', () => {
    const events: ServerSentEvent[] = [];
    const parser = eventStreamParser({ event: (event) => events.push(event) });
    parser.feed(': ping\nretry: 3000\ndata: 1\n\n');
    expect(events).toHaveLength(1);
  });

  it('refuse une ligne démesurée plutôt que de tout garder', () => {
    const parser = eventStreamParser({ event: () => undefined });
    expect(() => parser.feed('data: ' + 'x'.repeat(STREAM_MAX_LINE_LENGTH))).toThrow();
  });
});

describe('ApiEventStream', () => {
  const API = 'https://api.test';
  const PATH = '/v2/objectives/semi/assistant/events';
  const user: ApiUser = { id: 'u1', name: 'Léa', email: 'lea@exemple.com', roles: ['standard'] };
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const session = (accessToken: string, refreshToken: string, expiresAt = inMinutes(60)): StoredSession => ({
    user,
    session: { accessToken, refreshToken, expiresAt },
  });
  const OPENING = ': open\nretry: 3000\n\n';
  const reply = (id: string, messageId: string) => `event: turn.succeeded\nid: ${id}\ndata: {"replyMessageId":"${messageId}"}\n\n`;

  let subscription: Subscription | undefined;

  /** `withZone` : la vraie zone d'Angular, comme dans l'application (TestBed n'en a pas par défaut). */
  function setup(initial: StoredSession | null = session('a1', 'r1'), { withZone = false } = {}) {
    if (initial) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(initial));
    const server = fakeStreamFetch();
    // Chaque ouverture note si elle part de la zone d'Angular.
    const fetchedInZone: boolean[] = [];
    const fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      fetchedInZone.push(NgZone.isInAngularZone());
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    TestBed.configureTestingModule({
      providers: [
        { provide: API_URL, useValue: API },
        { provide: STREAM_FETCH, useValue: fetch },
        provideHttpClient(),
        provideHttpClientTesting(),
        ...(withZone ? [provideZoneChangeDetection()] : []),
      ],
    });
    const notices: StreamNotice[] = [];
    const noticedInZone: boolean[] = [];
    let completed = false;
    const follow = () => {
      subscription = TestBed.inject(ApiEventStream)
        .follow(PATH)
        .subscribe({
          next: (notice) => {
            notices.push(notice);
            noticedInZone.push(NgZone.isInAngularZone());
          },
          complete: () => (completed = true),
        });
      return subscription;
    };
    return {
      server,
      notices,
      fetchedInZone,
      noticedInZone,
      follow,
      isCompleted: () => completed,
      apiSession: TestBed.inject(ApiSession),
      httpMock: TestBed.inject(HttpTestingController),
    };
  }

  /** Laisse passer les promesses, puis `ms` millisecondes. */
  const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
  const events = (notices: StreamNotice[]) => notices.flatMap((notice) => (notice.kind === 'event' ? [notice.event] : []));
  const openings = (notices: StreamNotice[]) => notices.flatMap((notice) => (notice.kind === 'open' ? [notice.reopened] : []));

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    subscription?.unsubscribe();
    subscription = undefined;
    vi.useRealTimers();
    TestBed.resetTestingModule();
    localStorage.clear();
  });

  describe('l’ouverture', () => {
    it('ouvre le flux de l’API avec le jeton de la personne, et dit qu’il est ouvert', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();

      expect(server.connections).toHaveLength(1);
      expect(server.last().url).toBe(`${API}${PATH}`);
      expect(server.last().headers).toEqual({ accept: 'text/event-stream', authorization: 'Bearer a1' });
      expect(notices).toEqual([]);

      server.last().open();
      await tick();
      expect(notices).toEqual([{ kind: 'open', reopened: false }]);
    });

    it('n’ouvre rien tant que personne n’écoute', async () => {
      const { server } = setup();
      TestBed.inject(ApiEventStream).follow(PATH);
      await tick(STREAM_MAX_RETRY_MS);
      expect(server.connections).toHaveLength(0);
    });

    it('rend les événements du flux, et rien pour ses commentaires', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();
      server.last().open();
      server.last().write(OPENING);
      server.last().write(reply('e1', 'm9'));
      server.last().write(': ping\n\n');
      await tick();

      expect(notices).toEqual([
        { kind: 'open', reopened: false },
        { kind: 'event', event: { event: 'turn.succeeded', id: 'e1', data: '{"replyMessageId":"m9"}' } },
      ]);
    });

    it('lit un événement arrivé en plusieurs morceaux, même coupé au milieu d’un caractère', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();
      server.last().open();
      const bytes = new TextEncoder().encode('event: note\ndata: é\n\n');
      const cut = bytes.indexOf(0xc3) + 1; // entre les deux octets de « é »
      server.last().writeBytes(bytes.slice(0, cut));
      await tick();
      expect(events(notices)).toEqual([]);
      server.last().writeBytes(bytes.slice(cut));
      await tick();
      expect(events(notices)).toEqual([{ event: 'note', id: null, data: 'é' }]);
    });

    it('annonce dans la zone d’Angular, et lit en dehors (ses minuteurs ne retiennent pas l’application)', async () => {
      const { server, fetchedInZone, noticedInZone, follow } = setup(session('a1', 'r1'), { withZone: true });
      // Comme un store qui s'abonne depuis l'application.
      TestBed.inject(NgZone).run(() => follow());
      await tick();
      server.last().open();
      server.last().write(reply('e1', 'm9'));
      await tick();
      server.last().end();
      await tick(STREAM_RETRY_MS);

      expect(fetchedInZone).toEqual([false, false]);
      expect(noticedInZone).toEqual([true, true]);
    });

    it('sans session, n’ouvre rien et se termine', async () => {
      const { server, follow, isCompleted } = setup(null);
      follow();
      await tick();
      expect(server.connections).toHaveLength(0);
      expect(isCompleted()).toBe(true);
    });

    it('renouvelle d’abord un jeton qui expire bientôt', async () => {
      const { server, follow, httpMock } = setup(session('a1', 'r1', new Date(Date.now() + REFRESH_MARGIN_MS / 2).toISOString()));
      follow();
      await tick();
      expect(server.connections).toHaveLength(0);

      httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
      await tick();
      expect(server.last().headers['authorization']).toBe('Bearer a2');
    });
  });

  describe('ce qui termine le flux', () => {
    it.each([403, 404, 400])('un refus %i (le flux n’est pas à cette personne) : aucune nouvelle ouverture', async (status) => {
      const { server, notices, follow, isCompleted } = setup();
      follow();
      await tick();
      server.last().respond(status);
      await tick(STREAM_MAX_RETRY_MS * 4);

      expect(server.connections).toHaveLength(1);
      expect(notices).toEqual([]);
      expect(isCompleted()).toBe(true);
    });

    it('se désabonner ferme la connexion, et rien n’est rouvert', async () => {
      const { server, follow } = setup();
      const following = follow();
      await tick();
      server.last().open();
      await tick();
      expect(server.last().aborted).toBe(false);

      following.unsubscribe();
      await tick(STREAM_MAX_RETRY_MS * 4);
      expect(server.connections).toHaveLength(1);
      expect(server.last().aborted).toBe(true);
    });

    it('se désabonner avant la réponse, ou pendant l’attente d’une réouverture, arrête tout aussi', async () => {
      const first = setup();
      const pending = first.follow();
      await tick();
      pending.unsubscribe();
      await tick(STREAM_MAX_RETRY_MS * 4);
      expect(first.server.connections).toHaveLength(1);
      expect(first.server.last().aborted).toBe(true);
      TestBed.resetTestingModule();
      localStorage.clear();

      const second = setup();
      const waiting = second.follow();
      await tick();
      second.server.last().respond(503);
      await tick(STREAM_RETRY_MS - 1);
      waiting.unsubscribe();
      await tick(STREAM_MAX_RETRY_MS * 4);
      expect(second.server.connections).toHaveLength(1);
    });

    it('la session se ferme : le flux n’est pas rouvert', async () => {
      const { server, follow, apiSession, isCompleted } = setup();
      follow();
      await tick();
      server.last().open();
      await tick();

      apiSession.close();
      server.last().end();
      await tick(STREAM_MAX_RETRY_MS * 4);
      expect(server.connections).toHaveLength(1);
      expect(isCompleted()).toBe(true);
    });

    it('une autre personne se connecte dans un autre onglet : son jeton ne part jamais sur ce flux', async () => {
      const { server, follow, apiSession, isCompleted } = setup();
      follow();
      await tick();
      server.last().open();
      await tick();

      apiSession.open({ user: { ...user, id: 'u2', name: 'Noé' }, session: session('b1', 'q1').session });
      server.last().end();
      await tick(STREAM_MAX_RETRY_MS * 4);
      expect(server.connections).toHaveLength(1);
      expect(isCompleted()).toBe(true);
    });
  });

  describe('un jeton refusé (401)', () => {
    it('renouvelle la session, puis rouvre avec le nouveau jeton', async () => {
      const { server, notices, follow, httpMock } = setup();
      follow();
      await tick();
      server.last().respond(401);
      await tick();

      httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
      await tick();
      expect(server.connections).toHaveLength(2);
      expect(server.last().headers['authorization']).toBe('Bearer a2');

      server.last().open();
      await tick();
      expect(notices).toEqual([{ kind: 'open', reopened: false }]);
    });

    it('un jeton neuf refusé encore : le flux s’arrête, sans boucle', async () => {
      const { server, follow, httpMock, isCompleted } = setup();
      follow();
      await tick();
      server.last().respond(401);
      await tick();
      httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
      await tick();
      server.last().respond(401);
      await tick(STREAM_MAX_RETRY_MS * 4);

      httpMock.expectNone(`${API}/v2/auth/refresh`);
      expect(server.connections).toHaveLength(2);
      expect(isCompleted()).toBe(true);
    });

    it('un renouvellement refusé ferme la session, et le flux', async () => {
      const { server, follow, httpMock, apiSession, isCompleted } = setup();
      follow();
      await tick();
      server.last().respond(401);
      await tick();
      httpMock
        .expectOne(`${API}/v2/auth/refresh`)
        .flush({ error: { code: 'INVALID_SESSION', message: 'Invalid session' } }, { status: 401, statusText: 'Unauthorized' });
      await tick(STREAM_MAX_RETRY_MS * 4);

      expect(apiSession.current()).toBeNull();
      expect(server.connections).toHaveLength(1);
      expect(isCompleted()).toBe(true);
    });

    it('une panne pendant le renouvellement garde la session : le flux réessaie plus tard', async () => {
      const { server, follow, httpMock, apiSession, isCompleted } = setup();
      follow();
      await tick();
      server.last().respond(401);
      await tick();
      httpMock.expectOne(`${API}/v2/auth/refresh`).error(new ProgressEvent('error'));
      await tick();
      expect(apiSession.current()).not.toBeNull();
      expect(isCompleted()).toBe(false);

      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(2);
    });

    it('après une ouverture réussie, un 401 a de nouveau droit à un renouvellement', async () => {
      const { server, follow, httpMock } = setup();
      follow();
      await tick();
      server.last().respond(401);
      await tick();
      httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
      await tick();
      server.last().open();
      await tick();
      server.last().end();
      await tick(STREAM_RETRY_MS);

      server.last().respond(401);
      await tick();
      httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a3', 'r3'));
      await tick();
      expect(server.last().headers['authorization']).toBe('Bearer a3');
    });
  });

  describe('la réouverture', () => {
    it('le flux se ferme : il est rouvert après le délai par défaut, et le dit', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();
      server.last().open();
      await tick();
      server.last().end();

      await tick(STREAM_RETRY_MS - 1);
      expect(server.connections).toHaveLength(1);
      await tick(1);
      expect(server.connections).toHaveLength(2);

      server.last().open();
      server.last().write(reply('e2', 'm10'));
      await tick();
      expect(openings(notices)).toEqual([false, true]);
      expect(events(notices)).toHaveLength(1);
    });

    it('la connexion tombe après l’ouverture : même délai', async () => {
      const { server, follow } = setup();
      follow();
      await tick();
      server.last().open();
      await tick();
      server.last().drop();
      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(2);
    });

    it('attend le délai que le serveur donne (retry), borné', async () => {
      const { server, follow } = setup();
      follow();
      await tick();
      server.last().open();
      server.last().write(': open\nretry: 5000\n\n');
      await tick();
      server.last().end();
      await tick(4999);
      expect(server.connections).toHaveLength(1);
      await tick(1);
      expect(server.connections).toHaveLength(2);

      // Zéro ferait une rafale : au moins une seconde.
      server.last().open();
      server.last().write('retry: 0\n\n');
      await tick();
      server.last().end();
      await tick(STREAM_MIN_RETRY_MS - 1);
      expect(server.connections).toHaveLength(2);
      await tick(1);
      expect(server.connections).toHaveLength(3);

      // Et jamais plus d'une demi-minute.
      server.last().open();
      server.last().write('retry: 3600000\n\n');
      await tick();
      server.last().end();
      await tick(STREAM_MAX_RETRY_MS);
      expect(server.connections).toHaveLength(4);
    });

    it.each([
      ['le serveur est en panne (503)', (connection: ReturnType<ReturnType<typeof fakeStreamFetch>['last']>) => connection.respond(503)],
      ['le réseau est coupé', (connection: ReturnType<ReturnType<typeof fakeStreamFetch>['last']>) => connection.drop()],
      ['trop de requêtes (429)', (connection: ReturnType<ReturnType<typeof fakeStreamFetch>['last']>) => connection.respond(429)],
      ['un proxy répond une page à la place du flux', (connection: ReturnType<ReturnType<typeof fakeStreamFetch>['last']>) => connection.respond(200, 'text/html')],
    ])('%s : les essais s’espacent, 3 s, 6 s, 12 s, 24 s, puis 30 s', async (_, fail) => {
      const { server, notices, follow, isCompleted } = setup();
      follow();
      await tick();

      for (const [index, delay] of [3_000, 6_000, 12_000, 24_000, 30_000, 30_000].entries()) {
        fail(server.last());
        await tick(delay - 1);
        expect(server.connections, `essai ${index + 1}`).toHaveLength(index + 1);
        await tick(1);
        expect(server.connections, `essai ${index + 2}`).toHaveLength(index + 2);
      }
      expect(notices).toEqual([]);
      expect(isCompleted()).toBe(false);
    });

    it('une ouverture réussie remet l’attente au délai de départ', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();
      server.last().respond(503);
      await tick(3_000);
      server.last().respond(503);
      await tick(6_000);
      server.last().open();
      await tick();
      expect(openings(notices)).toEqual([false]);

      server.last().end();
      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(4);
      server.last().respond(503);
      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(5);
    });
  });

  describe('une connexion muette', () => {
    it('plus rien reçu depuis une minute : la connexion est fermée, puis rouverte', async () => {
      const { server, notices, follow } = setup();
      follow();
      await tick();
      server.last().open();
      server.last().write(OPENING);
      await tick();

      await tick(STREAM_IDLE_MS - 1);
      expect(server.last().aborted).toBe(false);
      await tick(1);
      expect(server.connections[0].aborted).toBe(true);

      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(2);
      server.last().open();
      await tick();
      expect(openings(notices)).toEqual([false, true]);
    });

    it('les « ping » du serveur la gardent ouverte', async () => {
      const { server, follow } = setup();
      follow();
      await tick();
      server.last().open();
      await tick();

      for (let minute = 0; minute < 5; minute++) {
        await tick(25_000);
        server.last().write(': ping\n\n');
        await tick(25_000);
        server.last().write(': ping\n\n');
      }
      expect(server.connections).toHaveLength(1);
      expect(server.last().aborted).toBe(false);
    });

    it('un serveur qui ne répond pas à l’ouverture est relancé de la même façon', async () => {
      const { server, follow } = setup();
      follow();
      await tick();
      await tick(STREAM_IDLE_MS);
      expect(server.connections[0].aborted).toBe(true);
      await tick(STREAM_RETRY_MS);
      expect(server.connections).toHaveLength(2);
    });
  });
});
