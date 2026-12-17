import type { ApiRole } from '../api/api.models';

/** Du plus étendu au plus simple : un compte qui cumule des rôles se dit par le plus étendu. */
const ACCOUNT_LABELS: readonly (readonly [ApiRole, string])[] = [
  ['admin', 'Compte admin'],
  ['premium', 'Compte premium'],
  ['standard', 'Compte standard'],
];

/**
 * Le type du compte, à écrire sous le nom de la personne : « Compte premium ». Vide sans rôle connu (une
 * session gardée avant que l'API ne rende les rôles, un compte à qui on les a retirés) : rien ne s'écrit.
 */
export function accountLabel(roles: readonly ApiRole[]): string {
  return ACCOUNT_LABELS.find(([role]) => roles.includes(role))?.[1] ?? '';
}

/**
 * Le prénom à écrire en signature d'une réplique (nouvel objectif, Akari) : le premier mot du nom.
 * Après une inscription, le nom vaut souvent l'adresse e-mail : une adresse n'est pas un prénom, et elle
 * déborderait de la colonne du nom. Sans prénom, on écrit `fallback` (« Toi »).
 */
export function firstName(name: string | null | undefined, fallback: string): string {
  const first = (name ?? '').trim().split(/\s+/)[0] ?? '';
  return first && !first.includes('@') ? first : fallback;
}
