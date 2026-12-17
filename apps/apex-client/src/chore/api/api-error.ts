import { HttpErrorResponse } from '@angular/common/http';
import { type MonoTypeOperatorFunction, type Observable, firstValueFrom, retry, throwError, timer } from 'rxjs';
import type { AkariQuotaDetails, AkariQuotaWindow } from './api.models';

/** Le serveur n'a pas répondu : pas de réseau, adresse injoignable, ou réponse bloquée par le navigateur. */
export const NETWORK_ERROR = 'NETWORK_ERROR';

/** Une réponse sans le corps d'erreur de l'API (hébergeur, proxy…), ou une panne inattendue. */
export const UNKNOWN_ERROR = 'UNKNOWN_ERROR';

/** Un champ refusé par la validation de l'API (`VALIDATION_ERROR`). */
export type ApiErrorDetail = {
  path: string;
  message: string;
};

/**
 * Une requête à l'API qui n'a pas abouti, d'après le corps d'erreur de l'API : `{ error: { code, message, details? } }`.
 * Le code est le contrat : le client choisit sa phrase d'après lui. Le message est technique (en anglais) :
 * il va dans la console, jamais à l'écran.
 */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    /** Le statut HTTP ; 0 quand le serveur n'a pas répondu. */
    readonly status: number,
    message: string,
    /** Les champs refusés par la validation : `details` quand l'API le rend en liste. */
    readonly details: readonly ApiErrorDetail[] = [],
    /**
     * Le détail du refus quand l'API le rend en objet (`AKARI_QUOTA_EXCEEDED` : la limite, l'usage, la fenêtre).
     * Tel que reçu : chaque lecteur vérifie ce qu'il y prend (akariQuotaOf).
     */
    readonly data: Readonly<Record<string, unknown>> | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type ErrorBody = { error?: { code?: unknown; message?: unknown; details?: unknown } };

/** Le corps d'une réponse d'erreur : déjà lu en JSON, ou encore en texte. */
function errorBodyOf(body: unknown): ErrorBody | null {
  if (typeof body === 'string') {
    try {
      return JSON.parse(body) as ErrorBody;
    } catch {
      return null;
    }
  }
  return typeof body === 'object' && body !== null ? (body as ErrorBody) : null;
}

/** N'importe quelle erreur d'une requête, en ApiError. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;

  if (error instanceof HttpErrorResponse) {
    if (error.status === 0) return new ApiError(NETWORK_ERROR, 0, error.message);

    const body = errorBodyOf(error.error)?.error;
    if (body && typeof body.code === 'string') {
      const details = Array.isArray(body.details) ? (body.details as ApiErrorDetail[]) : [];
      const data = isRecord(body.details) ? body.details : null;
      return new ApiError(body.code, error.status, typeof body.message === 'string' ? body.message : '', details, data);
    }
    return new ApiError(UNKNOWN_ERROR, error.status, error.message);
  }

  return new ApiError(UNKNOWN_ERROR, 0, error instanceof Error ? error.message : String(error));
}

/** Un objet JSON (ni liste, ni null). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Le code d'une erreur de l'API, ou undefined pour toute autre erreur. */
export function errorCodeOf(error: unknown): string | undefined {
  return error instanceof ApiError ? error.code : undefined;
}

const AKARI_QUOTA_WINDOWS: readonly string[] = ['total', 'day', 'month'] satisfies AkariQuotaWindow[];

/**
 * Le détail d'un refus `AKARI_QUOTA_EXCEEDED` : la limite, l'usage, la fenêtre et le moment où elle se relève.
 * Null pour toute autre erreur, ou quand l'API n'a pas rendu le détail attendu : l'écran dit alors le refus sans
 * chiffres, plutôt que d'en deviner.
 */
export function akariQuotaOf(error: unknown): AkariQuotaDetails | null {
  if (!(error instanceof ApiError) || error.code !== 'AKARI_QUOTA_EXCEEDED' || !error.data) return null;
  const { limit, used, window: quotaWindow, resetsAt } = error.data;
  const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
  if (!isCount(limit) || !isCount(used)) return null;
  if (typeof quotaWindow !== 'string' || !AKARI_QUOTA_WINDOWS.includes(quotaWindow)) return null;
  return { limit, used, window: quotaWindow as AkariQuotaWindow, resetsAt: typeof resetsAt === 'string' ? resetsAt : null };
}

/**
 * Une panne passagère, qu'un nouvel essai peut lever : pas de réponse (réseau, serveur qui se réveille),
 * trop de requêtes, ou panne du serveur. Une requête refusée (400, 401, 404, 409) ne l'est pas.
 */
export function isTransientError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);
}

/**
 * L'issue d'une requête refusée sans réponse claire : pas de réponse (réseau), ou panne du serveur. Le
 * serveur a pu faire ce qui était demandé avant que la réponse se perde ; une requête refusée (4xx, y
 * compris une limite de débit) n'a rien fait.
 */
export function isUnknownOutcome(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

/** Le délai avant le n-ième nouvel essai : 1 s, 2 s, 4 s, 8 s, puis 10 s. */
export function retryDelay(retryCount: number, firstDelayMs = 1000, maxDelayMs = 10_000): number {
  return Math.min(firstDelayMs * 2 ** Math.max(0, retryCount - 1), maxDelayMs);
}

export type TransientRetryOptions = {
  /** Le nombre de nouveaux essais au plus ; sans lui, ils continuent tant que la souscription vit. */
  maxRetries?: number;
  /** Appelé avant chaque nouvel essai, avec son rang (1, 2…) : pour dire, au bout de quelques-uns, que le serveur ne répond pas. */
  onRetry?: (retryCount: number) => void;
};

/**
 * Relance une requête (à construire avec `defer`, pour qu'elle reparte vraiment) tant que sa panne est
 * passagère, en espaçant les essais (retryDelay) : une coupure de réseau ou le serveur qui se réveille
 * (l'instance gratuite de Render dort au repos) ne fait rien abandonner. Une requête refusée (400, 401,
 * 404, 409) remonte tout de suite.
 */
export function retryWhileTransient<T>({ maxRetries = Infinity, onRetry }: TransientRetryOptions = {}): MonoTypeOperatorFunction<T> {
  return retry({
    count: maxRetries,
    delay: (error, retryCount) => {
      if (!isTransientError(error)) return throwError(() => error);
      onRetry?.(retryCount);
      return timer(retryDelay(retryCount));
    },
  });
}

/**
 * Une requête de l'API, en promesse : la réponse, ou une ApiError. Les stores enchaînent leurs écritures
 * dans une file de promesses (WriteQueue) : c'est la forme qu'ils attendent.
 */
export async function request<T>(response: Observable<T>): Promise<T> {
  try {
    return await firstValueFrom(response);
  } catch (error) {
    throw toApiError(error);
  }
}
