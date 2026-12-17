import { computed, inject } from '@angular/core';
import { patchState, signalStore, withComputed, withMethods } from '@ngrx/signals';
import { AuthApi } from '../api/auth.api';
import { ApiSession } from '../api/api-session';
import { UNKNOWN_ERROR, errorCodeOf } from '../api/api-error';
import type { ApiRole, ApiUser, SignedInResponse } from '../api/api.models';
import { SESSION_ANNOUNCEMENTS } from '../constants/messages.constante';
import { AnnoncesStore } from './annonces.store';
import { withRequestStatus } from './utils/loading-feature';

export type UserViewModel = {
  id: string;
  name: string;
  email: string;
};

export type LoginInput = {
  email: string;
  password: string;
};

export type SignupInput = {
  email: string;
  password: string;
  confirmPassword: string;
}

/**
 * Le compte est créé, mais l'adresse e-mail doit être confirmée avant qu'une session s'ouvre
 * (POST /v2/auth/register rend `session: null`). Ce n'est pas un code de l'API : SessionStore le pose.
 */
export const EMAIL_CONFIRMATION_REQUIRED = 'EMAIL_CONFIRMATION_REQUIRED';

const toUserViewModel = (user: ApiUser): UserViewModel => ({ id: user.id, name: user.name, email: user.email });

const NO_ROLE: readonly ApiRole[] = [];

/**
 * Le temps à laisser entre deux renouvellements de session demandés pour relire les rôles : l'API n'accepte que
 * quelques renouvellements par minute et par adresse (limite partagée avec la connexion), et une série de refus
 * ne doit pas l'épuiser.
 */
export const ROLES_RENEWAL_PAUSE_MS = 60_000;

/**
 * Le temps laissé au serveur pour fermer sa session quand la personne se déconnecte. Passé ce délai (serveur
 * endormi, réseau coupé), la session du navigateur se ferme quand même : personne n'attend pour partir.
 */
export const LOGOUT_WAIT_MS = 4_000;

/** Attend que `work` aboutisse ou non, `milliseconds` au plus. Ne lance jamais. */
const settledWithin = (work: Promise<unknown>, milliseconds: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    work.then(done, (error: unknown) => {
      console.error(error);
      done();
    });
  });

/** Les mêmes rôles, quel que soit leur ordre. */
export function sameRoles(a: readonly ApiRole[], b: readonly ApiRole[]): boolean {
  return a.length === b.length && a.every((role) => b.includes(role));
}

/**
 * La personne connectée, tirée de la session de l'API (ApiSession, qui garde les jetons dans le navigateur
 * et les renouvelle) : une session reprise à l'ouverture, renouvelée ou fermée, la change ici aussi.
 * SessionStore ouvre la session (connexion, création de compte). `error()` donne le code de l'API
 * (INVALID_CREDENTIALS, USER_ALREADY_EXIST…, ou EMAIL_CONFIRMATION_REQUIRED) : l'écran de connexion en
 * choisit la phrase (translateAuthError).
 *
 * `roles()` donne les rôles du compte (standard, premium, admin), tels que la dernière session les porte. Ils
 * servent à l'affichage : aucun écran ne s'ouvre ni ne se ferme d'après eux, le serveur reste seul juge
 * (403 `FORBIDDEN`, ou le quota d'Akari).
 */
export const SessionStore = signalStore(
  { providedIn: 'root' },
  withComputed((_, apiSession = inject(ApiSession)) => ({
    currentUser: computed<UserViewModel | null>(() => {
      const session = apiSession.current();
      return session ? toUserViewModel(session.user) : null;
    }),
    /** Les rôles du compte ; aucun sans session, ou pour une session gardée avant que l'API ne les rende. */
    roles: computed<readonly ApiRole[]>(() => apiSession.current()?.user.roles ?? NO_ROLE, { equal: sameRoles }),
  })),
  withComputed(({ currentUser }) => ({
    isAuthenticated: computed(() => currentUser() !== null),
    currentUserId: computed(() => currentUser()?.id ?? null),
  })),
  withRequestStatus(),
  withMethods((store,
    auth = inject(AuthApi),
    apiSession = inject(ApiSession),
    annonces = inject(AnnoncesStore)
  ) => {
    const open = (signedIn: SignedInResponse) => {
      apiSession.open(signedIn);
      // Une nouvelle session repart sans signalement : celui d'une session finie n'a plus lieu d'être.
      annonces.compris();
      patchState(store, { requestStatus: 'fulfilled' });
    };

    const fail = (error: unknown) => {
      console.error(error);
      patchState(store, { requestStatus: { error: errorCodeOf(error) ?? UNKNOWN_ERROR } });
    };

    // Le dernier renouvellement demandé pour relire les rôles (renewRoles).
    let rolesRenewedAt = Number.NEGATIVE_INFINITY;

    // La déconnexion en cours : un second geste attend la même.
    let loggingOut: Promise<void> | null = null;

    return {
      /** Le compte a ce rôle, d'après sa dernière session. */
      hasRole: (role: ApiRole): boolean => store.roles().includes(role),
      /**
       * Renouvelle la session pour relire les rôles du compte : un rôle donné ou retiré (un passage premium)
       * ne compte qu'à partir du jeton d'accès suivant. Rend true s'ils ont changé : une requête que le
       * serveur vient de refuser pour ce compte peut alors repartir. Une panne ne ferme rien, et rend false ;
       * un renouvellement demandé moins d'une minute après le précédent n'a pas lieu (ROLES_RENEWAL_PAUSE_MS).
       */
      renewRoles: async (): Promise<boolean> => {
        const now = Date.now();
        if (!store.isAuthenticated() || now - rolesRenewedAt < ROLES_RENEWAL_PAUSE_MS) return false;
        rolesRenewedAt = now;
        const before = store.roles();
        try {
          const outcome = await apiSession.refresh();
          return outcome.renewed && !sameRoles(before, store.roles());
        } catch (error) {
          console.error(error);
          return false;
        }
      },
      /** Ferme la session : plus aucun jeton n'est envoyé, la personne n'est plus connectée. */
      clearSession: () => {
        apiSession.close();
      },
      /**
       * « Me déconnecter ». La session du serveur d'abord (POST /v2/auth/logout : son jeton de renouvellement ne
       * vaut plus), puis celle du navigateur, quoi que le serveur ait répondu : un refus, une panne ou un
       * serveur lent (LOGOUT_WAIT_MS) ne retiennent personne. provideSessionEndRedirect ramène alors à la
       * connexion, dans cet onglet comme dans les autres. Si une autre personne s'est connectée entre-temps
       * dans un autre onglet, sa session ne se ferme pas.
       */
      logout: (): Promise<void> => {
        loggingOut ??= (async () => {
          const owner = apiSession.ownerId();
          if (owner === null) return;
          await settledWithin(auth.logout(), LOGOUT_WAIT_MS);
          if (apiSession.ownerId() !== owner) return;
          apiSession.close();
          annonces.annoncer(SESSION_ANNOUNCEMENTS.loggedOut);
        })().finally(() => {
          loggingOut = null;
        });
        return loggingOut;
      },
      login: async (input: LoginInput) => {
        patchState(store, { requestStatus: 'pending' });
        try {
          open(await auth.login({ email: input.email, password: input.password }));
        } catch (error) {
          fail(error);
        }
      },
      /** La confirmation du mot de passe est vérifiée par le formulaire : seuls l'adresse et le mot de passe partent. */
      signup: async (input: SignupInput) => {
        patchState(store, { requestStatus: 'pending' });
        try {
          const registered = await auth.register({ email: input.email, password: input.password });
          if (registered.session) {
            open({ user: registered.user, session: registered.session });
          } else {
            patchState(store, { requestStatus: { error: EMAIL_CONFIRMATION_REQUIRED } });
          }
        } catch (error) {
          fail(error);
        }
      },
    };
  }),
);
