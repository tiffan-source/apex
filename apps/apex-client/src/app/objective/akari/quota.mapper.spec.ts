import { motsAEviter } from '@empreinte-studio/angular/core';
import type { AkariQuotaDetails } from '../../../chore/api/api.models';
import { voiceIssues } from '../../../chore/constants/messages.constante';
import { AKARI_CLOSED, akariQuotaPhrase, akariQuotaReset } from './quota.mapper';

/*
 * Ce qu'Akari dit quand le compte ne lui permet pas, ou plus, de répondre : la limite rendue par le serveur,
 * puis le moment où elle se relève, lu dans le fuseau de la personne (le serveur compte en UTC).
 */

/** Le refus arrive le jeudi 17 décembre 2026 à 10 h UTC (11 h à Paris). */
const NOW = new Date('2026-12-17T10:00:00.000Z');
const PARIS = 'Europe/Paris';

const quota = (overrides: Partial<AkariQuotaDetails> = {}): AkariQuotaDetails => ({
  limit: 3,
  used: 3,
  window: 'total',
  resetsAt: null,
  ...overrides,
});
const daily = (overrides: Partial<AkariQuotaDetails> = {}) =>
  quota({ limit: 10, used: 10, window: 'day', resetsAt: '2026-12-18T00:00:00.000Z', ...overrides });
const monthly = (overrides: Partial<AkariQuotaDetails> = {}) =>
  quota({ limit: 50, used: 50, window: 'month', resetsAt: '2027-01-01T00:00:00.000Z', ...overrides });

describe('akariQuotaPhrase : la limite', () => {
  it('au total : la limite, sans moment de retour', () => {
    expect(akariQuotaPhrase(quota(), NOW, PARIS)).toBe('Ton compte me permet 3 réponses, et je te les ai données.');
  });

  it('par jour et par mois : la limite, sa fenêtre, puis le retour', () => {
    expect(akariQuotaPhrase(daily(), NOW, PARIS)).toBe(
      'Ton compte me permet 10 réponses par jour, et je te les ai données. Je te retrouve demain à 1\u00a0h.',
    );
    expect(akariQuotaPhrase(monthly(), NOW, PARIS)).toBe(
      'Ton compte me permet 50 réponses par mois, et je te les ai données. Je te retrouve le 1er janvier à 1\u00a0h.',
    );
  });

  it('accorde une seule réponse', () => {
    expect(akariQuotaPhrase(quota({ limit: 1, used: 1 }), NOW, PARIS)).toBe("Ton compte me permet 1 réponse, et je te l'ai donnée.");
  });

  it('dit la limite de la règle, pas l’usage, quand elle a été abaissée depuis', () => {
    expect(akariQuotaPhrase(quota({ limit: 3, used: 7 }), NOW, PARIS)).toBe('Ton compte me permet 3 réponses, et je te les ai données.');
  });

  it('sans détail, ou avec une limite à zéro : le compte n’a pas accès à Akari', () => {
    expect(akariQuotaPhrase(null, NOW, PARIS)).toBe(AKARI_CLOSED);
    expect(akariQuotaPhrase(quota({ limit: 0, used: 0 }), NOW, PARIS)).toBe(AKARI_CLOSED);
    expect(akariQuotaPhrase(daily({ limit: 0, used: 0 }), NOW, PARIS)).toBe(AKARI_CLOSED);
  });
});

describe('akariQuotaPhrase : le moment du retour, dans le fuseau de la personne', () => {
  it('minuit UTC est 1 h à Paris l’hiver, 2 h l’été', () => {
    expect(akariQuotaPhrase(daily(), NOW, PARIS)).toContain('Je te retrouve demain à 1\u00a0h.');
    const summer = daily({ resetsAt: '2026-07-02T00:00:00.000Z' });
    expect(akariQuotaPhrase(summer, new Date('2026-07-01T10:00:00.000Z'), PARIS)).toContain('Je te retrouve demain à 2\u00a0h.');
  });

  it('le retour tombe le jour même à l’ouest, et tout à l’est quand la journée y a déjà commencé', () => {
    // Los Angeles (UTC-8) : il est 2 h le 17, le quota se relève à 16 h le 17.
    expect(akariQuotaPhrase(daily(), NOW, 'America/Los_Angeles')).toContain("Je te retrouve aujourd'hui à 16\u00a0h.");
    // Kiritimati (UTC+14) : il est minuit le 18, le quota se relève à 14 h le 18.
    expect(akariQuotaPhrase(daily(), NOW, 'Pacific/Kiritimati')).toContain("Je te retrouve aujourd'hui à 14\u00a0h.");
  });

  it('dit minuit, midi, et les fuseaux à la demi-heure', () => {
    expect(akariQuotaPhrase(daily(), NOW, 'UTC')).toContain('Je te retrouve demain à minuit.');
    expect(akariQuotaPhrase(daily(), NOW, 'Etc/GMT-12')).toContain('Je te retrouve demain à midi.');
    expect(akariQuotaPhrase(daily(), NOW, 'Asia/Kolkata')).toContain('Je te retrouve demain à 5\u00a0h\u00a030.');
  });

  it('ne laisse pas la ligne se couper dans l’heure : ses espaces sont insécables', () => {
    const hour = akariQuotaPhrase(daily(), NOW, PARIS);
    const halfHour = akariQuotaPhrase(daily(), NOW, 'Asia/Kolkata');
    expect(hour.endsWith('à 1\u00a0h.')).toBe(true);
    expect(halfHour.endsWith('à 5\u00a0h\u00a030.')).toBe(true);
    // Aucune espace ordinaire ne touche le « h ».
    expect(hour).not.toMatch(/ h\b|\bh /);
    expect(halfHour).not.toMatch(/ h\b|\bh /);
  });

  it('à plus d’un jour : la date, « 1er » pour le premier du mois', () => {
    expect(akariQuotaPhrase(monthly(), NOW, PARIS)).toContain('Je te retrouve le 1er janvier à 1\u00a0h.');
    const midMonth = monthly({ resetsAt: '2027-02-01T00:00:00.000Z' });
    expect(akariQuotaPhrase(midMonth, new Date('2027-01-20T10:00:00.000Z'), 'America/Los_Angeles')).toContain(
      'Je te retrouve le 31 janvier à 16\u00a0h.',
    );
  });

  it('sans fuseau donné, lit celui de l’appareil', () => {
    expect(akariQuotaPhrase(daily(), NOW)).toMatch(/^Ton compte me permet 10 réponses par jour, et je te les ai données\. Je te retrouve .+\.$/);
  });

  it('ne promet rien quand la date manque, est illisible ou déjà passée', () => {
    const limit = 'Ton compte me permet 10 réponses par jour, et je te les ai données.';
    expect(akariQuotaPhrase(daily({ resetsAt: null }), NOW, PARIS)).toBe(limit);
    expect(akariQuotaPhrase(daily({ resetsAt: 'bientôt' }), NOW, PARIS)).toBe(limit);
    expect(akariQuotaPhrase(daily({ resetsAt: '2026-12-17T00:00:00.000Z' }), NOW, PARIS)).toBe(limit);
    expect(akariQuotaPhrase(daily({ resetsAt: NOW.toISOString() }), NOW, PARIS)).toBe(limit);
  });
});

describe('akariQuotaReset', () => {
  it('rend le début de la fenêtre suivante, s’il est à venir', () => {
    expect(akariQuotaReset(daily(), NOW)).toEqual(new Date('2026-12-18T00:00:00.000Z'));
    expect(akariQuotaReset(monthly(), NOW)).toEqual(new Date('2027-01-01T00:00:00.000Z'));
  });

  it('rend null sans détail, au total, pour une date illisible ou passée', () => {
    expect(akariQuotaReset(null, NOW)).toBeNull();
    expect(akariQuotaReset(quota(), NOW)).toBeNull();
    expect(akariQuotaReset(quota({ resetsAt: '2026-12-18T00:00:00.000Z' }), NOW)).toBeNull();
    expect(akariQuotaReset(daily({ resetsAt: null }), NOW)).toBeNull();
    expect(akariQuotaReset(daily({ resetsAt: 'bientôt' }), NOW)).toBeNull();
    expect(akariQuotaReset(daily({ resetsAt: '2026-12-17T09:59:59.000Z' }), NOW)).toBeNull();
  });
});

describe('la voix du quota', () => {
  const phrases = [
    AKARI_CLOSED,
    akariQuotaPhrase(quota(), NOW, PARIS),
    akariQuotaPhrase(quota({ limit: 1, used: 1 }), NOW, PARIS),
    akariQuotaPhrase(daily(), NOW, PARIS),
    akariQuotaPhrase(daily(), NOW, 'America/Los_Angeles'),
    akariQuotaPhrase(daily(), NOW, 'UTC'),
    akariQuotaPhrase(daily(), NOW, 'Asia/Kolkata'),
    akariQuotaPhrase(monthly(), NOW, PARIS),
  ];

  it.each(phrases)('« %s » parle comme Empreinte', (phrase) => {
    expect(motsAEviter(phrase)).toEqual([]);
    expect(voiceIssues(phrase)).toEqual([]);
  });
});
