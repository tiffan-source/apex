import { formatHorizon } from './objective-view.mapper';
import { dueDateChange, fromDateInputValue, toDateInputValue } from './date-input.mapper';

/*
 * Ces tests valent dans tous les fuseaux. Ils ont aussi été lancés avec TZ=America/Montreal et TZ=Asia/Tokyo.
 */
describe('date-input.mapper', () => {
  const NOW = new Date(2026, 9, 19);

  it('lit un champ date en heure locale, à minuit', () => {
    const date = fromDateInputValue('2026-06-01');
    expect(date && [date.getFullYear(), date.getMonth(), date.getDate(), date.getHours()]).toEqual([2026, 5, 1, 0]);
  });

  it('lit un champ mois comme le 1er du mois', () => {
    const date = fromDateInputValue('2027-05');
    expect(date && [date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2027, 4, 1]);
  });

  it('refuse une valeur vide ou impossible', () => {
    expect(fromDateInputValue('')).toBeUndefined();
    expect(fromDateInputValue(null)).toBeUndefined();
    expect(fromDateInputValue('2026-02-31')).toBeUndefined();
    expect(fromDateInputValue('2026-13-01')).toBeUndefined();
    expect(fromDateInputValue('1er juin')).toBeUndefined();
  });

  it('l’horizon garde le mois choisi, dans tous les fuseaux', () => {
    expect(formatHorizon(fromDateInputValue('2026-06-01')?.toISOString(), NOW)).toBe("Jusqu'en juin");
    expect(formatHorizon(fromDateInputValue('2026-05-31')?.toISOString(), NOW)).toBe("Jusqu'en mai");
    expect(formatHorizon(fromDateInputValue('2027-01-01')?.toISOString(), NOW)).toBe("Jusqu'en janvier 2027");
  });

  it('fait l’aller-retour champ → échéance ISO → champ sans perdre de jour', () => {
    for (const value of ['2026-01-01', '2026-03-29', '2026-06-01', '2026-10-25', '2026-12-31', '2028-02-29'])
      expect(toDateInputValue(fromDateInputValue(value)?.toISOString())).toBe(value);
  });

  it('préremplit un champ depuis une échéance, en heure locale', () => {
    expect(toDateInputValue(new Date(2026, 5, 1))).toBe('2026-06-01');
    expect(toDateInputValue(new Date(2026, 5, 1, 23, 30).toISOString())).toBe('2026-06-01');
    expect(toDateInputValue('')).toBe('');
    expect(toDateInputValue(undefined)).toBe('');
    expect(toDateInputValue('pas une date')).toBe('');
  });
});

describe('dueDateChange : ce qu’une feuille demande pour une échéance', () => {
  it('rien (undefined) quand le champ n’a pas changé : l’échéance reste telle quelle', () => {
    expect(dueDateChange('2027-05-15', '2027-05-15')).toBeUndefined();
    expect(dueDateChange('', '')).toBeUndefined();
    expect(dueDateChange(' 2027-05-15 ', '2027-05-15')).toBeUndefined();
    expect(dueDateChange(null, '')).toBeUndefined();
    expect(dueDateChange(undefined, '')).toBeUndefined();
  });

  it('le retrait (null) quand le champ a été vidé', () => {
    expect(dueDateChange('', '2027-05-15')).toBeNull();
    expect(dueDateChange('   ', '2027-05-15')).toBeNull();
    expect(dueDateChange(null, '2027-05-15')).toBeNull();
  });

  it('la date choisie, à minuit en heure locale', () => {
    const chosen = dueDateChange('2027-06-01', '2027-05-15');
    expect(chosen).toBeInstanceOf(Date);
    expect([chosen?.getFullYear(), chosen?.getMonth(), chosen?.getDate(), chosen?.getHours()]).toEqual([2027, 5, 1, 0]);
    const first = dueDateChange('2027-06-01', '');
    expect([first?.getFullYear(), first?.getMonth(), first?.getDate()]).toEqual([2027, 5, 1]);
  });

  it('une valeur illisible ne retire rien : l’échéance reste telle quelle', () => {
    expect(dueDateChange('2027-02-31', '2027-05-15')).toBeUndefined();
    expect(dueDateChange('bientôt', '2027-05-15')).toBeUndefined();
  });
});
