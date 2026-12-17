import { compter } from '@empreinte-studio/angular/core';
import type { AkariQuotaDetails } from '../../../chore/api/api.models';

/*
 * Ce qu'Akari dit quand le compte ne lui permet pas, ou plus, de répondre : le serveur a refusé l'envoi d'un
 * message (403 `AKARI_QUOTA_EXCEEDED`, ou `FORBIDDEN` quand aucune règle n'ouvre Akari à ce compte ; apex-brain,
 * ADR 0009). Le client ne compte rien et ne ferme rien : il dit la limite que le serveur a rendue, et le moment
 * où elle se relève. Un tour réussi compte pour un : la limite se dit en réponses d'Akari.
 */

/** Aucune règle n'ouvre Akari à ce compte, sa limite est à zéro, ou le détail du refus n'est pas lisible. */
export const AKARI_CLOSED = "Ton compte ne me permet pas de te répondre pour l'instant.";

/** Le jour, l'heure et le mois d'un instant, lus dans un fuseau. */
type LocalMoment = { dayNumber: number; day: number; month: string; hour: number; minute: number };

/**
 * Un instant, lu dans le fuseau de la personne (`timeZone` absent : celui du navigateur). Le serveur compte en
 * UTC : minuit UTC n'est pas minuit chez elle.
 */
function localMoment(instant: Date, timeZone?: string): LocalMoment {
  const read = (options: Intl.DateTimeFormatOptions) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('fr-FR', { timeZone, ...options }).formatToParts(instant).map(({ type, value }) => [type, value]),
    );
  const numbers = read({ year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const year = Number(numbers['year']);
  const month = Number(numbers['month']);
  const day = Number(numbers['day']);
  return {
    // Le rang du jour, pour compter les jours entre deux instants sans tenir compte de l'heure.
    dayNumber: Date.UTC(year, month - 1, day) / 86_400_000,
    day,
    month: read({ month: 'long' })['month'],
    hour: Number(numbers['hour']),
    minute: Number(numbers['minute']),
  };
}

/**
 * « minuit », « midi », « 1 h », « 5 h 30 ». Les espaces de l'heure sont insécables : la ligne ne se coupe pas
 * entre le nombre et son « h ».
 */
function hourOf({ hour, minute }: LocalMoment): string {
  if (minute === 0 && hour === 0) return 'minuit';
  if (minute === 0 && hour === 12) return 'midi';
  return minute === 0 ? `${hour}\u00a0h` : `${hour}\u00a0h\u00a0${String(minute).padStart(2, '0')}`;
}

/** « aujourd'hui à 16 h », « demain à 1 h », « le 1er janvier à 1 h ». */
function returnMoment(resetsAt: Date, now: Date, timeZone?: string): string {
  const back = localMoment(resetsAt, timeZone);
  const today = localMoment(now, timeZone);
  const hour = `à ${hourOf(back)}`;
  if (back.dayNumber === today.dayNumber) return `aujourd'hui ${hour}`;
  if (back.dayNumber === today.dayNumber + 1) return `demain ${hour}`;
  return `le ${back.day === 1 ? '1er' : back.day} ${back.month} ${hour}`;
}

/**
 * Le moment où le quota se relève, s'il est à venir : le début de la fenêtre suivante. Null pour une limite
 * « au total », une date illisible ou déjà passée (le prochain envoi dira ce qu'il en est).
 */
export function akariQuotaReset(quota: AkariQuotaDetails | null, now: Date = new Date()): Date | null {
  if (!quota?.resetsAt || quota.window === 'total') return null;
  const resetsAt = new Date(quota.resetsAt);
  return Number.isNaN(resetsAt.getTime()) || resetsAt.getTime() <= now.getTime() ? null : resetsAt;
}

/**
 * La phrase d'Akari pour un envoi que le compte ne permet pas : sa limite, puis le moment où il répondra de
 * nouveau. Sans détail (`FORBIDDEN`, détail illisible) ou avec une limite à zéro, le compte n'a pas accès à Akari.
 */
export function akariQuotaPhrase(quota: AkariQuotaDetails | null, now: Date = new Date(), timeZone?: string): string {
  if (!quota || quota.limit <= 0) return AKARI_CLOSED;

  const replies = compter(quota.limit, 'réponse');
  const given = quota.limit === 1 ? "je te l'ai donnée" : 'je te les ai données';
  const every = quota.window === 'day' ? ' par jour' : quota.window === 'month' ? ' par mois' : '';
  const limit = `Ton compte me permet ${replies}${every}, et ${given}.`;

  const resetsAt = akariQuotaReset(quota, now);
  return resetsAt ? `${limit} Je te retrouve ${returnMoment(resetsAt, now, timeZone)}.` : limit;
}
