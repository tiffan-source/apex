import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { API_URL } from '../api/api.config';
import { SESSION_STORAGE_KEY } from '../api/api-session';
import { AuthApi } from '../api/auth.api';
import { SessionStore } from '../stores/session.store';
import { provideSessionEndRedirect } from './session.provider';

function setup(authenticated: boolean) {
  const isAuthenticated = signal(authenticated);
  TestBed.configureTestingModule({
    providers: [provideRouter([]), provideSessionEndRedirect(), { provide: SessionStore, useValue: { isAuthenticated } }],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
  TestBed.tick();
  return { isAuthenticated, navigate };
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
});

describe('provideSessionEndRedirect', () => {
  it('mène à la connexion quand la session prend fin', () => {
    const { isAuthenticated, navigate } = setup(true);
    expect(navigate).not.toHaveBeenCalled();

    isAuthenticated.set(false);
    TestBed.tick();
    expect(navigate).toHaveBeenCalledWith(['/auth']);
  });

  it('ne fait rien à l’ouverture sans session (authGuard s’en charge), ni à la connexion', () => {
    const { isAuthenticated, navigate } = setup(false);
    isAuthenticated.set(true);
    TestBed.tick();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('« Me déconnecter » (SessionStore.logout) mène à la connexion, que le serveur ait répondu ou non', async () => {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        user: { id: 'u1', name: 'Léa', email: 'lea@exemple.com', roles: ['standard'] },
        session: { accessToken: 'a1', refreshToken: 'r1', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logout = vi.fn().mockRejectedValue(new Error('réseau coupé'));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideSessionEndRedirect(),
        { provide: API_URL, useValue: 'https://api.test' },
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: { logout } },
      ],
    });
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const store = TestBed.inject(SessionStore);
    TestBed.tick();
    expect(store.isAuthenticated()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();

    await store.logout();
    TestBed.tick();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith(['/auth']);
    localStorage.clear();
  });
});
