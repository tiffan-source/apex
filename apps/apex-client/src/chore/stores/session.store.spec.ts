import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { LiveAnnouncer } from '@angular/cdk/a11y';
import { TestBed } from '@angular/core/testing';
import { API_URL } from '../api/api.config';
import { ApiError } from '../api/api-error';
import { ApiSession, SESSION_STORAGE_KEY } from '../api/api-session';
import { AuthApi } from '../api/auth.api';
import type { ApiRole, SignedInResponse } from '../api/api.models';
import { AnnoncesStore } from './annonces.store';
import { EMAIL_CONFIRMATION_REQUIRED, LOGOUT_WAIT_MS, ROLES_RENEWAL_PAUSE_MS, SessionStore, sameRoles } from './session.store';
import { SESSION_ANNOUNCEMENTS, voiceIssues } from '../constants/messages.constante';

/*
 * La personne connectée, tirée de la session de l'API : reprise à l'ouverture sans attendre le serveur,
 * connexion et création de compte par l'API, codes d'erreur gardés pour l'écran de connexion, rôles du compte,
 * déconnexion.
 */

const LEA = { id: 'u1', name: 'Léa Martin', email: 'lea@exemple.com' };
const SIGNED_IN: SignedInResponse = {
  user: { ...LEA, roles: ['standard'] },
  session: { accessToken: 'a1', refreshToken: 'r1', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
};
/** La session rendue par l'API après un renouvellement, avec les rôles du moment. */
const renewedWith = (roles: ApiRole[], token = 'a2'): SignedInResponse => ({
  user: { ...LEA, roles },
  session: { accessToken: token, refreshToken: `r-${token}`, expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
});
const REFRESH_URL = 'https://api.test/v2/auth/refresh';

function setup() {
  const auth = { login: vi.fn(), register: vi.fn(), logout: vi.fn(async () => undefined) };
  const announce = vi.fn().mockResolvedValue(undefined);
  TestBed.configureTestingModule({
    providers: [
      { provide: API_URL, useValue: 'https://api.test' },
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AuthApi, useValue: auth },
      { provide: LiveAnnouncer, useValue: { announce } },
    ],
  });
  return {
    store: TestBed.inject(SessionStore),
    apiSession: TestBed.inject(ApiSession),
    annonces: TestBed.inject(AnnoncesStore),
    httpMock: TestBed.inject(HttpTestingController),
    auth,
    /** Ce qui est dit aux lecteurs d'écran. */
    announce,
  };
}

/** Laisse passer les promesses (la requête de renouvellement part après quelques tours). */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  TestBed.resetTestingModule();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('SessionStore', () => {
  it('reprend la personne de la session gardée dans le navigateur', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store } = setup();
    expect(store.isAuthenticated()).toBe(true);
    expect(store.currentUser()).toEqual(LEA);
    expect(store.currentUserId()).toBe('u1');
  });

  it('sans session gardée, personne n’est connecté', () => {
    const { store } = setup();
    expect(store.isAuthenticated()).toBe(false);
    expect(store.currentUserId()).toBeNull();
  });

  it('la connexion ouvre la session de l’API, et efface le signalement d’une session finie', async () => {
    const { store, apiSession, annonces, auth } = setup();
    annonces.signaler("Je n'ai pas pu enregistrer ce pas. Vérifie ta connexion, puis réessaie.");
    auth.login.mockResolvedValue(SIGNED_IN);

    const done = store.login({ email: 'lea@exemple.com', password: 'secret1' });
    expect(store.isPending()).toBe(true);
    await done;

    expect(auth.login).toHaveBeenCalledWith({ email: 'lea@exemple.com', password: 'secret1' });
    expect(apiSession.current()).toEqual(SIGNED_IN);
    expect(store.currentUser()).toEqual(LEA);
    expect(store.isFulfilled()).toBe(true);
    expect(annonces.signalement()).toBeNull();
  });

  it('une connexion refusée garde le code de l’API, jamais son message', async () => {
    const { store, auth } = setup();
    auth.login.mockRejectedValue(new ApiError('INVALID_CREDENTIALS', 401, 'Invalid email or password.'));
    await store.login({ email: 'lea@exemple.com', password: 'faux' });
    expect(store.error()).toBe('INVALID_CREDENTIALS');
    expect(store.isAuthenticated()).toBe(false);
  });

  it('une panne inattendue donne UNKNOWN_ERROR', async () => {
    const { store, auth } = setup();
    auth.login.mockRejectedValue(new Error('boom'));
    await store.login({ email: 'lea@exemple.com', password: 'secret1' });
    expect(store.error()).toBe('UNKNOWN_ERROR');
  });

  it('la création de compte n’envoie que l’adresse et le mot de passe, et ouvre la session rendue', async () => {
    const { store, auth } = setup();
    auth.register.mockResolvedValue(SIGNED_IN);
    await store.signup({ email: 'lea@exemple.com', password: 'secret1', confirmPassword: 'secret1' });
    expect(auth.register).toHaveBeenCalledWith({ email: 'lea@exemple.com', password: 'secret1' });
    expect(store.currentUser()).toEqual(LEA);
  });

  it('un compte créé dont l’adresse attend sa confirmation n’ouvre pas de session', async () => {
    const { store, auth } = setup();
    auth.register.mockResolvedValue({ user: SIGNED_IN.user, session: null });
    await store.signup({ email: 'lea@exemple.com', password: 'secret1', confirmPassword: 'secret1' });
    expect(store.isAuthenticated()).toBe(false);
    expect(store.error()).toBe(EMAIL_CONFIRMATION_REQUIRED);
  });

  it('suit la session : fermée (renouvellement refusé, autre onglet), la personne n’est plus connectée', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, apiSession } = setup();
    apiSession.close();
    expect(store.isAuthenticated()).toBe(false);
  });

  it('clearSession ferme la session de l’API', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, apiSession } = setup();
    store.clearSession();
    expect(apiSession.current()).toBeNull();
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
  });
});

describe('SessionStore : les rôles du compte', () => {
  it('donne les rôles de la session, et dit si le compte en a un', () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(renewedWith(['standard', 'premium'], 'a1')));
    const { store } = setup();
    expect(store.roles()).toEqual(['standard', 'premium']);
    expect(store.hasRole('premium')).toBe(true);
    expect(store.hasRole('standard')).toBe(true);
    expect(store.hasRole('admin')).toBe(false);
  });

  it('aucun rôle sans session, ni pour une session gardée avant que l’API ne les rende', () => {
    const signedOut = setup();
    expect(signedOut.store.roles()).toEqual([]);
    expect(signedOut.store.hasRole('standard')).toBe(false);
    TestBed.resetTestingModule();

    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ user: LEA, session: SIGNED_IN.session }));
    const legacy = setup();
    expect(legacy.store.isAuthenticated()).toBe(true);
    expect(legacy.store.currentUser()).toEqual(LEA);
    expect(legacy.store.roles()).toEqual([]);
  });

  it('la connexion apporte les rôles ; la fermeture les retire', async () => {
    const { store, auth } = setup();
    auth.login.mockResolvedValue(renewedWith(['standard', 'admin'], 'a1'));
    await store.login({ email: 'lea@exemple.com', password: 'secret1' });
    expect(store.roles()).toEqual(['standard', 'admin']);
    // La personne affichée reste la même : les rôles ne sont pas dans son modèle d'écran.
    expect(store.currentUser()).toEqual(LEA);

    store.clearSession();
    expect(store.roles()).toEqual([]);
  });

  it('garde la même liste tant que les rôles ne changent pas (un renouvellement ne réveille pas l’écran)', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, apiSession } = setup();
    const before = store.roles();
    apiSession.open(renewedWith(['standard']));
    expect(store.roles()).toBe(before);
    apiSession.open(renewedWith(['standard', 'premium'], 'a3'));
    expect(store.roles()).toEqual(['standard', 'premium']);
  });

  it('sameRoles compare sans tenir compte de l’ordre', () => {
    expect(sameRoles(['standard', 'premium'], ['premium', 'standard'])).toBe(true);
    expect(sameRoles([], [])).toBe(true);
    expect(sameRoles(['standard'], ['standard', 'premium'])).toBe(false);
    expect(sameRoles(['standard'], ['premium'])).toBe(false);
  });
});

describe('SessionStore : relire les rôles (renewRoles)', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
  afterEach(() => vi.useRealTimers());

  it('renouvelle la session et dit vrai quand les rôles ont changé', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, httpMock } = setup();

    const changed = store.renewRoles();
    await settle();
    const request = httpMock.expectOne(REFRESH_URL);
    expect(request.request.body).toEqual({ refreshToken: 'r1' });
    request.flush(renewedWith(['standard', 'premium']));

    expect(await changed).toBe(true);
    expect(store.roles()).toEqual(['standard', 'premium']);
    httpMock.verify();
  });

  it('dit faux quand le compte garde les mêmes rôles', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, apiSession, httpMock } = setup();

    const changed = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(renewedWith(['standard']));

    expect(await changed).toBe(false);
    // La session est tout de même renouvelée.
    expect(apiSession.current()?.session.accessToken).toBe('a2');
  });

  it('dit vrai aussi quand un rôle a été retiré', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(renewedWith(['standard', 'premium'], 'a1')));
    const { store, httpMock } = setup();

    const changed = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(renewedWith(['standard']));

    expect(await changed).toBe(true);
    expect(store.roles()).toEqual(['standard']);
  });

  it('une panne ne ferme rien et dit faux', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, httpMock } = setup();

    const changed = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(
      { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many requests' } },
      { status: 429, statusText: 'Too Many Requests' },
    );

    expect(await changed).toBe(false);
    expect(store.isAuthenticated()).toBe(true);
    expect(store.roles()).toEqual(['standard']);
  });

  it('un renouvellement refusé ferme la session, comme partout, et dit faux', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, httpMock } = setup();

    const changed = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(
      { error: { code: 'INVALID_SESSION', message: 'Invalid session' } },
      { status: 401, statusText: 'Unauthorized' },
    );

    expect(await changed).toBe(false);
    expect(store.isAuthenticated()).toBe(false);
  });

  it('sans session, ne demande rien', async () => {
    const { store, httpMock } = setup();
    expect(await store.renewRoles()).toBe(false);
    httpMock.expectNone(REFRESH_URL);
  });

  it('pas plus d’un renouvellement par minute : l’API en accepte peu, et les partage avec la connexion', async () => {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));
    const { store, httpMock } = setup();

    const first = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(renewedWith(['standard']));
    expect(await first).toBe(false);

    // Un refus de plus dans la minute : aucun renouvellement, même si le rôle a changé entre-temps.
    vi.advanceTimersByTime(ROLES_RENEWAL_PAUSE_MS - 1);
    expect(await store.renewRoles()).toBe(false);
    httpMock.expectNone(REFRESH_URL);

    // La minute passée, le suivant a lieu.
    vi.advanceTimersByTime(1);
    const later = store.renewRoles();
    await settle();
    httpMock.expectOne(REFRESH_URL).flush(renewedWith(['standard', 'premium'], 'a3'));
    expect(await later).toBe(true);
  });
});

describe('SessionStore : « Me déconnecter »', () => {
  const signedIn = () => localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(SIGNED_IN));

  it('ferme la session du serveur, puis celle du navigateur, et le dit', async () => {
    signedIn();
    const { store, apiSession, auth, announce } = setup();
    // Le serveur ferme sa session avec le jeton de la personne : celle du navigateur est encore ouverte.
    let openDuringCall: boolean | undefined;
    auth.logout.mockImplementation(async () => {
      openDuringCall = apiSession.current() !== null;
    });

    await store.logout();

    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(openDuringCall).toBe(true);
    expect(store.isAuthenticated()).toBe(false);
    expect(store.currentUser()).toBeNull();
    expect(store.roles()).toEqual([]);
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(announce).toHaveBeenCalledWith(SESSION_ANNOUNCEMENTS.loggedOut, 'polite');
  });

  it.each([
    ['le serveur refuse (401)', new ApiError('UNAUTHENTICATED', 401, 'Authentication required')],
    ['le serveur ne répond pas', new ApiError('NETWORK_ERROR', 0, 'Failed to fetch')],
    ['le serveur est en panne (500)', new ApiError('INTERNAL_ERROR', 500, 'Internal error')],
  ])('%s : la session du navigateur se ferme quand même', async (_, failure) => {
    signedIn();
    const { store, auth, announce } = setup();
    auth.logout.mockRejectedValue(failure);

    await expect(store.logout()).resolves.toBeUndefined();

    expect(store.isAuthenticated()).toBe(false);
    expect(localStorage.getItem(SESSION_STORAGE_KEY)).toBeNull();
    expect(announce).toHaveBeenCalledWith(SESSION_ANNOUNCEMENTS.loggedOut, 'polite');
  });

  it('un serveur lent ne retient personne : passé le délai, la session du navigateur se ferme', async () => {
    vi.useFakeTimers();
    try {
      signedIn();
      const { store, auth } = setup();
      auth.logout.mockReturnValue(new Promise<undefined>(() => undefined));

      const leaving = store.logout();
      await vi.advanceTimersByTimeAsync(LOGOUT_WAIT_MS - 1);
      expect(store.isAuthenticated()).toBe(true);

      await vi.advanceTimersByTimeAsync(1);
      await leaving;
      expect(store.isAuthenticated()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('deux gestes à la suite : une seule déconnexion', async () => {
    signedIn();
    const { store, auth, announce } = setup();
    let answer: () => void = () => undefined;
    auth.logout.mockReturnValue(new Promise<undefined>((resolve) => (answer = () => resolve(undefined))));

    const first = store.logout();
    const second = store.logout();
    expect(second).toBe(first);
    answer();
    await Promise.all([first, second]);

    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it('sans session : rien ne part, rien n’est dit', async () => {
    const { store, auth, announce } = setup();
    await store.logout();
    expect(auth.logout).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it('une autre personne s’est connectée entre-temps dans un autre onglet : sa session reste ouverte', async () => {
    signedIn();
    const { store, apiSession, auth, announce } = setup();
    let answer: () => void = () => undefined;
    auth.logout.mockReturnValue(new Promise<undefined>((resolve) => (answer = () => resolve(undefined))));

    const leaving = store.logout();
    apiSession.open({ user: { id: 'u2', name: 'Noé', email: 'noe@exemple.com', roles: ['standard'] }, session: SIGNED_IN.session });
    answer();
    await leaving;

    expect(store.currentUser()?.id).toBe('u2');
    expect(announce).not.toHaveBeenCalled();
  });

  it('après une reconnexion, une nouvelle déconnexion est possible', async () => {
    signedIn();
    const { store, auth } = setup();
    await store.logout();
    auth.login.mockResolvedValue(SIGNED_IN);
    await store.login({ email: 'lea@exemple.com', password: 'secret1' });
    expect(store.isAuthenticated()).toBe(true);

    await store.logout();
    expect(auth.logout).toHaveBeenCalledTimes(2);
    expect(store.isAuthenticated()).toBe(false);
  });

  it('parle comme Empreinte, sans accorder la personne', () => {
    expect(SESSION_ANNOUNCEMENTS.loggedOut).toBe('Ta session est fermée.');
    expect(voiceIssues(SESSION_ANNOUNCEMENTS.loggedOut)).toEqual([]);
  });
});
