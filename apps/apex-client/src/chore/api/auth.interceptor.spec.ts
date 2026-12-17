import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { API_URL } from './api.config';
import { NETWORK_ERROR, UNKNOWN_ERROR } from './api-error';
import { ApiSession, REFRESH_MARGIN_MS, SESSION_STORAGE_KEY, type StoredSession, knownRoles } from './api-session';
import type { ApiUser } from './api.models';
import { authInterceptor } from './auth.interceptor';

/*
 * La session auprès de l'API et l'intercepteur qui envoie son jeton : en-tête Bearer vers l'API seulement,
 * renouvellement avant l'expiration ou sur un 401, session fermée quand le renouvellement est refusé,
 * gardée pendant une panne, partagée entre les onglets ; les rôles de la personne, tels que l'API les rend.
 */

const API = 'https://api.test';
const user: ApiUser = { id: 'u1', name: 'Léa', email: 'lea@exemple.com', roles: ['standard'] };

const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const session = (accessToken: string, refreshToken: string, expiresAt = inMinutes(60)): StoredSession => ({
  user,
  session: { accessToken, refreshToken, expiresAt },
});

/** Une autre personne, connectée dans un autre onglet. */
const otherPerson: StoredSession = {
  user: { id: 'u2', name: 'Noé', email: 'noe@exemple.com', roles: ['standard'] },
  session: { accessToken: 'b1', refreshToken: 'q1', expiresAt: inMinutes(60) },
};

const stored = (): StoredSession | null => {
  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as StoredSession) : null;
};

/** Laisse passer les promesses (le jeton est lu avant que la requête parte). */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

let httpMock: HttpTestingController | undefined;

function setup(initial: StoredSession | null) {
  if (initial) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(initial));
  TestBed.configureTestingModule({
    providers: [
      { provide: API_URL, useValue: API },
      provideHttpClient(withInterceptors([authInterceptor])),
      provideHttpClientTesting(),
    ],
  });
  httpMock = TestBed.inject(HttpTestingController);
  return {
    http: TestBed.inject(HttpClient),
    httpMock,
    apiSession: TestBed.inject(ApiSession),
  };
}

beforeEach(() => localStorage.clear());

afterEach(() => {
  httpMock?.verify();
  httpMock = undefined;
  TestBed.resetTestingModule();
  localStorage.clear();
});

describe('ApiSession', () => {
  it('reprend la session gardée dans le navigateur, sans attendre le serveur', () => {
    const { apiSession } = setup(session('a1', 'r1'));
    expect(apiSession.current()?.user).toEqual(user);
  });

  it('ignore une session illisible', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, '{"user":{"id":"u1"}}');
    const { apiSession } = setup(null);
    expect(apiSession.current()).toBeNull();
  });

  it('ouvre et ferme la session, dans le navigateur aussi', () => {
    const { apiSession } = setup(null);
    apiSession.open(session('a1', 'r1'));
    expect(stored()?.session.accessToken).toBe('a1');
    apiSession.close();
    expect(apiSession.current()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('suit une connexion ou une fermeture faite dans un autre onglet', () => {
    const { apiSession } = setup(session('a1', 'r1'));
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session('a2', 'r2')));
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    expect(apiSession.current()?.session.accessToken).toBe('a2');

    localStorage.removeItem(SESSION_STORAGE_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    expect(apiSession.current()).toBeNull();
  });
});

describe('ApiSession : les rôles de la personne', () => {
  it('garde les rôles que l’API rend, dans la session et dans le navigateur', () => {
    const { apiSession } = setup(null);
    apiSession.open({ ...session('a1', 'r1'), user: { ...user, roles: ['standard', 'premium'] } });
    expect(apiSession.current()?.user.roles).toEqual(['standard', 'premium']);
    expect(stored()?.user.roles).toEqual(['standard', 'premium']);
  });

  it('ignore un rôle que ce client ne connaît pas, et ne garde chaque rôle qu’une fois', () => {
    const { apiSession } = setup(null);
    const roles = ['premium', 'beta', 'standard', 'premium', 7] as unknown as ApiUser['roles'];
    apiSession.open({ ...session('a1', 'r1'), user: { ...user, roles } });
    expect(apiSession.current()?.user.roles).toEqual(['standard', 'premium']);
    expect(stored()?.user.roles).toEqual(['standard', 'premium']);
  });

  it('une session gardée avant que l’API ne rende les rôles reste ouverte, sans rôle', () => {
    const legacy = { user: { id: 'u1', name: 'Léa', email: 'lea@exemple.com' }, session: session('a1', 'r1').session };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(legacy));
    const { apiSession } = setup(null);
    expect(apiSession.current()?.user).toEqual({ id: 'u1', name: 'Léa', email: 'lea@exemple.com', roles: [] });
    expect(apiSession.current()?.session.accessToken).toBe('a1');
  });

  it('une session gardée avec des rôles illisibles n’en a aucun', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ ...session('a1', 'r1'), user: { ...user, roles: 'admin' } }));
    const { apiSession } = setup(null);
    expect(apiSession.current()?.user.roles).toEqual([]);
  });

  it('le renouvellement rend les rôles du moment : un rôle donné depuis apparaît alors', async () => {
    const legacy = { user: { id: 'u1', name: 'Léa', email: 'lea@exemple.com' }, session: session('a1', 'r1').session };
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(legacy));
    const { httpMock, apiSession } = setup(null);

    const renewed = apiSession.refresh();
    await settle();
    httpMock.expectOne(`${API}/v2/auth/refresh`).flush({ ...session('a2', 'r2'), user: { ...user, roles: ['standard', 'premium'] } });
    expect(await renewed).toEqual({ renewed: true });
    expect(apiSession.current()?.user.roles).toEqual(['standard', 'premium']);
    expect(stored()?.user.roles).toEqual(['standard', 'premium']);
  });

  it('un autre onglet apporte les rôles de sa session', () => {
    const { apiSession } = setup(session('a1', 'r1'));
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ ...session('a2', 'r2'), user: { ...user, roles: ['standard', 'admin'] } }));
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    expect(apiSession.current()?.user.roles).toEqual(['standard', 'admin']);
  });

  it('knownRoles : les rôles connus, du plus simple au plus étendu ; rien pour ce qui n’est pas une liste', () => {
    expect(knownRoles(['admin', 'standard'])).toEqual(['standard', 'admin']);
    expect(knownRoles([])).toEqual([]);
    expect(knownRoles(undefined)).toEqual([]);
    expect(knownRoles(null)).toEqual([]);
    expect(knownRoles('premium')).toEqual([]);
    expect(knownRoles({ 0: 'premium' })).toEqual([]);
  });
});

describe('authInterceptor', () => {
  it('envoie le jeton de la personne à l’API', async () => {
    const { http, httpMock } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    const request = httpMock.expectOne(`${API}/v2/objectives`);
    expect(request.request.headers.get('Authorization')).toBe('Bearer a1');
    request.flush({ objectives: [], tasks: [] });
    await expect(response).resolves.toEqual({ objectives: [], tasks: [] });
  });

  it('n’envoie jamais le jeton à un autre hôte, ni aux routes qui ouvrent une session', async () => {
    const { http, httpMock } = setup(session('a1', 'r1'));
    void firstValueFrom(http.get('https://ailleurs.test/v2/objectives'));
    void firstValueFrom(http.get('https://api.test.ailleurs.test/v2/objectives'));
    void firstValueFrom(http.post(`${API}/v2/auth/login`, {}));
    await settle();

    for (const url of ['https://ailleurs.test/v2/objectives', 'https://api.test.ailleurs.test/v2/objectives', `${API}/v2/auth/login`]) {
      const request = httpMock.expectOne(url);
      expect(request.request.headers.has('Authorization'), url).toBe(false);
      request.flush({});
    }
  });

  it('la déconnexion part avec le jeton, renouvelé d’abord s’il expire : c’est lui que le serveur ferme', async () => {
    const fresh = setup(session('a1', 'r1'));
    void firstValueFrom(fresh.http.post(`${API}/v2/auth/logout`, null));
    await settle();
    const direct = fresh.httpMock.expectOne(`${API}/v2/auth/logout`);
    expect(direct.request.headers.get('Authorization')).toBe('Bearer a1');
    direct.flush(null, { status: 204, statusText: 'No Content' });
    fresh.httpMock.verify();
    TestBed.resetTestingModule();
    localStorage.clear();

    const expiring = setup(session('a1', 'r1', new Date(Date.now() + REFRESH_MARGIN_MS / 2).toISOString()));
    void firstValueFrom(expiring.http.post(`${API}/v2/auth/logout`, null));
    await settle();
    expiring.httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
    await settle();
    expect(expiring.httpMock.expectOne(`${API}/v2/auth/logout`).request.headers.get('Authorization')).toBe('Bearer a2');
  });

  it('sans session, la requête part sans jeton', async () => {
    const { http, httpMock } = setup(null);
    void firstValueFrom(http.get(`${API}/v2/objectives`)).catch(() => undefined);
    await settle();
    const request = httpMock.expectOne(`${API}/v2/objectives`);
    expect(request.request.headers.has('Authorization')).toBe(false);
    request.flush({ error: { code: 'UNAUTHENTICATED', message: 'Missing token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
  });

  it('renouvelle d’abord un jeton qui expire bientôt, une seule fois pour plusieurs requêtes', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1', new Date(Date.now() + REFRESH_MARGIN_MS / 2).toISOString()));
    const first = firstValueFrom(http.get(`${API}/v2/objectives`));
    const second = firstValueFrom(http.get(`${API}/v2/tasks/today-focus`));
    await settle();

    const refresh = httpMock.expectOne(`${API}/v2/auth/refresh`);
    expect(refresh.request.body).toEqual({ refreshToken: 'r1' });
    expect(refresh.request.headers.has('Authorization')).toBe(false);
    refresh.flush(session('a2', 'r2'));
    await settle();

    for (const url of [`${API}/v2/objectives`, `${API}/v2/tasks/today-focus`]) {
      const request = httpMock.expectOne(url);
      expect(request.request.headers.get('Authorization')).toBe('Bearer a2');
      request.flush([]);
    }
    await Promise.all([first, second]);
    expect(apiSession.current()?.session.refreshToken).toBe('r2');
    expect(stored()?.session.refreshToken).toBe('r2');
  });

  it('un jeton refusé (401) : un renouvellement, puis un seul nouvel essai', async () => {
    const { http, httpMock } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock
      .expectOne(`${API}/v2/objectives`)
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    httpMock.expectOne(`${API}/v2/auth/refresh`).flush(session('a2', 'r2'));
    await settle();

    const retry = httpMock.expectOne(`${API}/v2/objectives`);
    expect(retry.request.headers.get('Authorization')).toBe('Bearer a2');
    retry.flush({ objectives: [], tasks: [] });
    await expect(response).resolves.toEqual({ objectives: [], tasks: [] });
  });

  it('un renouvellement refusé ferme la session, et l’erreur remonte', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock
      .expectOne(`${API}/v2/objectives`)
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    httpMock
      .expectOne(`${API}/v2/auth/refresh`)
      .flush({ error: { code: 'INVALID_SESSION', message: 'Session expired' } }, { status: 401, statusText: 'Unauthorized' });

    await expect(response).rejects.toMatchObject({ status: 401 });
    expect(apiSession.current()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('une panne pendant le renouvellement garde la session, et c’est la panne qui remonte', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock
      .expectOne(`${API}/v2/objectives`)
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    httpMock.expectOne(`${API}/v2/auth/refresh`).error(new ProgressEvent('error'));

    // On ne déconnecte personne pour une panne : l'écran dira de vérifier la connexion.
    await expect(response).rejects.toMatchObject({ code: NETWORK_ERROR, status: 0 });
    expect(apiSession.current()?.session.refreshToken).toBe('r1');
    expect(stored()?.session.refreshToken).toBe('r1');
  });

  it('un 401 qui ne vient pas de l’API (proxy, portail captif) pendant le renouvellement garde la session', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock
      .expectOne(`${API}/v2/objectives`)
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    httpMock.expectOne(`${API}/v2/auth/refresh`).flush('<html>Sign in to the network</html>', { status: 401, statusText: 'Unauthorized' });

    await expect(response).rejects.toMatchObject({ code: UNKNOWN_ERROR, status: 401 });
    expect(apiSession.current()?.session.refreshToken).toBe('r1');
  });

  it('un renouvellement refusé n’efface pas la session qu’un autre onglet vient d’ouvrir, et la requête ne repart pas avec elle', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock
      .expectOne(`${API}/v2/objectives`)
      .flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();
    // Pendant le renouvellement, une autre personne se connecte dans un autre onglet.
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(otherPerson));
    httpMock
      .expectOne(`${API}/v2/auth/refresh`)
      .flush({ error: { code: 'INVALID_SESSION', message: 'Session expired' } }, { status: 401, statusText: 'Unauthorized' });

    await expect(response).rejects.toMatchObject({ status: 401 });
    httpMock.expectNone(`${API}/v2/objectives`);
    expect(stored()?.user.id).toBe('u2');
    expect(apiSession.current()?.user.id).toBe('u2');
  });

  it('une requête refusée ne repart pas avec la session d’une autre personne, connectée entre-temps', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1'));
    const response = firstValueFrom(http.post(`${API}/v2/objectives`, { title: 'Guitare' }));
    await settle();
    const sent = httpMock.expectOne(`${API}/v2/objectives`);
    expect(sent.request.headers.get('Authorization')).toBe('Bearer a1');

    // Noé se connecte dans un autre onglet pendant que la requête de Léa est en route.
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(otherPerson));
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    sent.flush({ error: { code: 'UNAUTHENTICATED', message: 'Invalid token' } }, { status: 401, statusText: 'Unauthorized' });
    await settle();

    await expect(response).rejects.toMatchObject({ status: 401 });
    httpMock.expectNone(`${API}/v2/auth/refresh`);
    httpMock.expectNone(`${API}/v2/objectives`);
    expect(apiSession.current()?.user.id).toBe('u2');
    expect(stored()?.session.refreshToken).toBe('q1');
  });

  it('un renouvellement pendant lequel une autre personne se connecte ne lui prend pas son jeton', async () => {
    const { http, httpMock } = setup(session('a1', 'r1', new Date(Date.now() + REFRESH_MARGIN_MS / 2).toISOString()));
    const response = firstValueFrom(http.post(`${API}/v2/objectives`, { title: 'Guitare' }));
    await settle();

    const refresh = httpMock.expectOne(`${API}/v2/auth/refresh`);
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(otherPerson));
    window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }));
    refresh.flush(session('a2', 'r2'));
    await settle();

    // La requête de Léa part sans jeton : l'API la refuse, et rien ne repart.
    const sent = httpMock.expectOne(`${API}/v2/objectives`);
    expect(sent.request.headers.has('Authorization')).toBe(false);
    sent.flush({ error: { code: 'UNAUTHENTICATED', message: 'Missing token' } }, { status: 401, statusText: 'Unauthorized' });
    await expect(response).rejects.toMatchObject({ status: 401 });
    httpMock.expectNone(`${API}/v2/auth/refresh`);
  });

  it('reprend la session qu’un autre onglet a renouvelée, sans réutiliser un jeton de renouvellement consommé', async () => {
    const { http, httpMock, apiSession } = setup(session('a1', 'r1', new Date(Date.now() + REFRESH_MARGIN_MS / 2).toISOString()));
    // Un autre onglet a renouvelé la session ; l'événement « storage » n'est pas encore arrivé ici.
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session('a2', 'r2')));

    const response = firstValueFrom(http.get(`${API}/v2/objectives`));
    await settle();

    httpMock.expectNone(`${API}/v2/auth/refresh`);
    const request = httpMock.expectOne(`${API}/v2/objectives`);
    expect(request.request.headers.get('Authorization')).toBe('Bearer a2');
    request.flush({ objectives: [], tasks: [] });
    await response;
    expect(apiSession.current()?.session.refreshToken).toBe('r2');
  });
});
