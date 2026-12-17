import { Injectable, InjectionToken, NgZone, inject } from '@angular/core';
import { Observable } from 'rxjs';
import { API_URL } from './api.config';
import { ApiSession } from './api-session';

/*
 * Les flux d'événements de l'API (Server-Sent Events, `text/event-stream`) : ce que le serveur annonce en direct
 * à la personne, sans attendre qu'on l'interroge (apex-brain, ADR 0010). Le client SSE des navigateurs
 * (EventSource) n'envoie pas d'en-tête `Authorization` : le flux est lu avec fetch, au fil de l'eau.
 *
 * Un flux est un confort, jamais une obligation : il n'est pas rejoué (un événement publié pendant une coupure
 * est perdu), l'API tourne sur une seule instance, et un proxy peut le couper. Qui le suit relit donc l'état à
 * chaque réouverture, et ses pannes ne sont jamais signalées à la personne.
 */

/** Un événement d'un flux : son nom (`event`, « message » par défaut), ses données et le dernier `id` reçu. */
export type ServerSentEvent = {
  readonly event: string;
  readonly data: string;
  readonly id: string | null;
};

/** Ce que reçoit qui lit un flux au fil de l'eau. */
export type EventStreamHandlers = {
  /** Un événement complet : au moins une ligne `data`, puis une ligne vide. */
  event(event: ServerSentEvent): void;
  /** Le délai de reconnexion que le serveur demande (champ `retry`), en millisecondes. */
  retry?(milliseconds: number): void;
  /** Un commentaire (« : ping ») : le serveur est toujours là. */
  comment?(text: string): void;
};

/** Une ligne plus longue que cela n'est pas un événement de l'API : la lecture s'arrête plutôt que de tout garder. */
export const STREAM_MAX_LINE_LENGTH = 1_000_000;

/** La première fin de ligne (CR ou LF) à partir de `from` ; -1 s'il n'y en a pas encore. */
function lineEnd(text: string, from: number): number {
  const carriageReturn = text.indexOf('\r', from);
  const lineFeed = text.indexOf('\n', from);
  if (carriageReturn === -1) return lineFeed;
  return lineFeed === -1 ? carriageReturn : Math.min(carriageReturn, lineFeed);
}

/**
 * Lit un flux `text/event-stream` par morceaux, comme le navigateur le fait pour EventSource (norme HTML,
 * « Server-sent events ») : des lignes finies par LF, CRLF ou CR, des champs `event`, `data`, `id` et `retry`,
 * des commentaires qui commencent par « : », et une ligne vide qui clôt l'événement. Un morceau peut s'arrêter
 * n'importe où : la fin d'une ligne attend le morceau suivant.
 */
export function eventStreamParser(handlers: EventStreamHandlers): { feed(chunk: string): void } {
  let buffer = '';
  let beginning = true;
  // Le morceau précédent finissait par CR : un LF en tête du suivant termine la même ligne.
  let afterCarriageReturn = false;
  let data: string[] = [];
  let name = '';
  let lastId: string | null = null;

  const dispatch = () => {
    // Sans donnée, rien n'est annoncé (mais `id` et `retry` ont compté).
    if (data.length > 0) handlers.event({ event: name || 'message', data: data.join('\n'), id: lastId });
    data = [];
    name = '';
  };

  const readLine = (line: string) => {
    if (line === '') return dispatch();
    if (line.startsWith(':')) return handlers.comment?.(line.slice(1).trim());

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const rest = colon === -1 ? '' : line.slice(colon + 1);
    const value = rest.startsWith(' ') ? rest.slice(1) : rest;

    if (field === 'event') name = value;
    else if (field === 'data') data.push(value);
    else if (field === 'id' && !value.includes('\0')) lastId = value;
    else if (field === 'retry' && /^\d+$/.test(value)) handlers.retry?.(Number(value));
    // Tout autre champ est ignoré.
  };

  return {
    feed(chunk: string): void {
      if (!chunk) return;
      let text = chunk;
      if (beginning) {
        beginning = false;
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      }
      if (afterCarriageReturn) {
        afterCarriageReturn = false;
        if (text.startsWith('\n')) text = text.slice(1);
      }
      buffer += text;

      let start = 0;
      for (let end = lineEnd(buffer, start); end !== -1; end = lineEnd(buffer, start)) {
        readLine(buffer.slice(start, end));
        const crlf = buffer[end] === '\r' && buffer[end + 1] === '\n';
        if (buffer[end] === '\r' && end + 1 === buffer.length) afterCarriageReturn = true;
        start = end + (crlf ? 2 : 1);
      }
      buffer = buffer.slice(start);
      if (buffer.length > STREAM_MAX_LINE_LENGTH) throw new Error('Event stream line too long');
    },
  };
}

/** Ce qu'un flux suivi dit à qui l'écoute. */
export type StreamNotice =
  /**
   * Le flux est ouvert. `reopened` : il l'a déjà été depuis l'abonnement ; ce que le serveur a annoncé pendant
   * la coupure est perdu, à qui écoute de relire l'état.
   */
  | { readonly kind: 'open'; readonly reopened: boolean }
  | { readonly kind: 'event'; readonly event: ServerSentEvent };

/** Le délai avant de rouvrir un flux, tant que le serveur n'en donne pas un autre (`retry`). */
export const STREAM_RETRY_MS = 3_000;

/** Les bornes du délai de reconnexion : jamais en rafale, jamais plus d'une demi-minute. */
export const STREAM_MIN_RETRY_MS = 1_000;
export const STREAM_MAX_RETRY_MS = 30_000;

/**
 * Rien reçu depuis une minute : la connexion est réputée morte, et rouverte. Le serveur écrit au moins toutes
 * les 25 secondes (« : ping ») ; une connexion coupée sans bruit (veille, changement de réseau) ne le dirait pas.
 */
export const STREAM_IDLE_MS = 60_000;

/** fetch, que les tests remplacent. */
export const STREAM_FETCH = new InjectionToken<typeof fetch>('STREAM_FETCH', {
  providedIn: 'root',
  factory: () => (input, init) => globalThis.fetch(input, init),
});

/** L'issue d'une connexion : finie après avoir été ouverte, pas ouverte, jeton refusé, ou refusée pour de bon. */
type ConnectionOutcome = 'ended' | 'failed' | 'unauthorized' | 'refused';

/** Les statuts qu'un nouvel essai peut lever (comme isTransientError) ; un autre refus (403, 404) est définitif. */
const isTransientStatus = (status: number) => status === 408 || status === 425 || status === 429 || status >= 500;

/** Attend `milliseconds`, ou moins si `closed` est levé. */
const wait = (milliseconds: number, closed: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (closed.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      closed.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, milliseconds);
    closed.addEventListener('abort', done, { once: true });
  });

/**
 * Suit un flux d'événements de l'API pour la personne connectée, tant qu'on y est abonné.
 *
 * - Le jeton d'accès part dans `Authorization: Bearer`, vers l'API seulement, renouvelé d'abord s'il expire
 *   bientôt (ApiSession) ; c'est celui de la personne connectée à l'ouverture, jamais celui d'une autre.
 * - Un jeton refusé (401) : un renouvellement de session, puis une nouvelle ouverture. Une session finie, un
 *   second 401 ou un autre refus (403, 404 : le flux n'est pas à cette personne) terminent le flux.
 * - Le flux se ferme (redéploiement, proxy, réseau, plus rien reçu depuis une minute) : il est rouvert après le
 *   délai que le serveur a donné (`retry`, 3 s) ; tant que l'ouverture n'aboutit pas, ce délai double, jusqu'à 30 s.
 * - Se désabonner ferme la connexion.
 *
 * La lecture tourne hors de la zone d'Angular (ses minuteurs ne retiennent pas l'application) ; ce qu'elle
 * annonce y revient.
 */
@Injectable({ providedIn: 'root' })
export class ApiEventStream {
  private readonly apiUrl = inject(API_URL);
  private readonly session = inject(ApiSession);
  private readonly fetch = inject(STREAM_FETCH);
  private readonly zone = inject(NgZone);

  /** `path` : la route du flux, à partir de l'adresse de l'API (« /v2/… »). */
  follow(path: string): Observable<StreamNotice> {
    const url = `${this.apiUrl}${path}`;
    return new Observable<StreamNotice>((subscriber) => {
      const closing = new AbortController();
      const owner = this.session.ownerId();
      const emit = (notice: StreamNotice) => {
        if (!closing.signal.aborted) this.zone.run(() => subscriber.next(notice));
      };
      const finish = () => this.zone.run(() => subscriber.complete());

      this.zone.runOutsideAngular(() => {
        void this.run(url, owner, closing.signal, emit).then(finish, finish);
      });
      return () => closing.abort();
    });
  }

  private async run(url: string, owner: string | null, closed: AbortSignal, emit: (notice: StreamNotice) => void): Promise<void> {
    let retryMs = STREAM_RETRY_MS;
    let failures = 0;
    let openedBefore = false;
    let renewedSinceOpen = false;

    const handlers = {
      open: () => {
        emit({ kind: 'open', reopened: openedBefore });
        openedBefore = true;
        failures = 0;
        renewedSinceOpen = false;
      },
      event: (event: ServerSentEvent) => emit({ kind: 'event', event }),
      retry: (milliseconds: number) => {
        retryMs = Math.min(Math.max(milliseconds, STREAM_MIN_RETRY_MS), STREAM_MAX_RETRY_MS);
      },
    };

    // Un tour : une connexion, et ce qu'il faut faire quand elle se termine.
    const attempt = async (): Promise<ConnectionOutcome | 'reconnect'> => {
      const token = await this.session.accessToken(owner);
      // Plus de session, ou celle d'une autre personne : il n'y a plus rien à suivre.
      if (!token) return 'refused';
      if (closed.aborted) return 'ended';

      const outcome = await this.connect(url, token, closed, handlers);
      if (outcome !== 'unauthorized' || closed.aborted) return outcome;

      // Un jeton neuf que l'API refuse encore : inutile d'insister.
      if (renewedSinceOpen) return 'refused';
      const renewal = await this.session.refresh(owner);
      if (renewal.renewed) {
        renewedSinceOpen = true;
        return 'reconnect';
      }
      // La session a pris fin (ApiSession l'a fermée) ; sinon, une panne a empêché le renouvellement.
      return renewal.failure ? 'failed' : 'refused';
    };

    while (!closed.aborted) {
      // Rien ne doit arrêter la boucle sans le dire : une panne inattendue est une ouverture qui n'aboutit pas.
      const outcome = await attempt().catch((): ConnectionOutcome => 'failed');
      if (closed.aborted || outcome === 'refused') return;
      if (outcome === 'reconnect') continue;

      if (outcome === 'failed') failures += 1;
      const delay = outcome === 'failed' ? Math.min(retryMs * 2 ** (failures - 1), STREAM_MAX_RETRY_MS) : retryMs;
      await wait(delay, closed);
    }
  }

  /** Une connexion : ouverte, lue jusqu'à sa fin. Ne lance jamais : son issue dit quoi faire ensuite. */
  private async connect(
    url: string,
    token: string,
    closed: AbortSignal,
    handlers: { open(): void; event(event: ServerSentEvent): void; retry(milliseconds: number): void },
  ): Promise<ConnectionOutcome> {
    const connection = new AbortController();
    const stop = () => connection.abort();
    closed.addEventListener('abort', stop, { once: true });

    let idle: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(idle);
      idle = setTimeout(stop, STREAM_IDLE_MS);
    };

    let opened = false;
    try {
      alive();
      const response = await this.fetch(url, {
        headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` },
        signal: connection.signal,
      });

      const isStream = response.ok && !!response.body && (response.headers.get('content-type') ?? '').includes('text/event-stream');
      if (!isStream) {
        // Un refus arrive en JSON avant tout flux ; une réponse qui n'est pas un flux (proxy, portail) est une panne.
        void response.body?.cancel().catch(() => undefined);
        if (response.status === 401) return 'unauthorized';
        return response.ok || isTransientStatus(response.status) ? 'failed' : 'refused';
      }

      opened = true;
      alive();
      handlers.open();

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const parser = eventStreamParser({ event: handlers.event, retry: handlers.retry });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return 'ended';
        alive();
        parser.feed(decoder.decode(value, { stream: true }));
      }
    } catch {
      // Coupée (réseau, minuteur, désabonnement) : après avoir été ouverte, c'est une fin ; avant, une panne.
      return opened ? 'ended' : 'failed';
    } finally {
      clearTimeout(idle);
      closed.removeEventListener('abort', stop);
      // Ferme la connexion si elle ne l'est pas déjà (une ligne trop longue, une réponse qui n'est pas un flux).
      connection.abort();
    }
  }
}
