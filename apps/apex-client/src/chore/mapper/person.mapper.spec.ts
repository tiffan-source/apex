import { motsAEviter } from '@empreinte-studio/angular/core';
import { voiceIssues } from '../constants/messages.constante';
import { accountLabel, firstName } from './person.mapper';

describe('accountLabel', () => {
  it('dit le type du compte d’après son rôle', () => {
    expect(accountLabel(['standard'])).toBe('Compte standard');
    expect(accountLabel(['premium'])).toBe('Compte premium');
    expect(accountLabel(['admin'])).toBe('Compte admin');
  });

  it('un compte qui cumule des rôles se dit par le plus étendu, quel que soit leur ordre', () => {
    expect(accountLabel(['standard', 'premium'])).toBe('Compte premium');
    expect(accountLabel(['premium', 'standard'])).toBe('Compte premium');
    expect(accountLabel(['standard', 'premium', 'admin'])).toBe('Compte admin');
    expect(accountLabel(['admin', 'standard'])).toBe('Compte admin');
  });

  it('n’écrit rien sans rôle', () => {
    expect(accountLabel([])).toBe('');
  });

  it.each([accountLabel(['standard']), accountLabel(['premium']), accountLabel(['admin'])])('« %s » parle comme Empreinte', (label) => {
    expect(motsAEviter(label)).toEqual([]);
    expect(voiceIssues(label)).toEqual([]);
  });
});

describe('firstName', () => {
  it('garde le premier mot du nom', () => {
    expect(firstName('Léa Martin', 'Toi')).toBe('Léa');
    expect(firstName('  Léa   Martin ', 'Toi')).toBe('Léa');
  });

  it("écrit « Toi » sans nom", () => {
    expect(firstName('', 'Toi')).toBe('Toi');
    expect(firstName('   ', 'Toi')).toBe('Toi');
    expect(firstName(null, 'Toi')).toBe('Toi');
    expect(firstName(undefined, 'Toi')).toBe('Toi');
  });

  it("n'écrit jamais une adresse e-mail en guise de prénom", () => {
    expect(firstName('lea.martin@example.com', 'Toi')).toBe('Toi');
  });
});
