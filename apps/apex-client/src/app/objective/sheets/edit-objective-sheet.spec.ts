import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { motsAEviter } from '@empreinte-studio/angular/core';
import { ObjectiveStore } from '../../../chore/stores/objective.store';
import { voiceIssues } from '../../../chore/constants/messages.constante';
import {
  EditObjectiveSheet,
  OBJECTIVE_HORIZON_HELP,
  OBJECTIVE_HORIZON_REMOVAL_HELP,
  OBJECTIVE_TITLE_REQUIRED,
  type EditObjectiveSheetData,
} from './edit-objective-sheet';

const DATA: EditObjectiveSheetData = {
  objective: {
    id: 'obj-1',
    title: 'Courir un semi-marathon en mai',
    description: 'Trois sorties par semaine.',
    why: 'Pour me prouver que je peux tenir.',
    // Le 15 mai 2027 à minuit, heure locale
    dueDate: new Date(2027, 4, 15).toISOString(),
  },
};

describe('EditObjectiveSheet', () => {
  let fixture: ComponentFixture<EditObjectiveSheet>;
  let element: HTMLElement;
  let store: { editObjective: ReturnType<typeof vi.fn>; objectiveDetail: (id: string) => unknown };
  /** Tout ce que l'objectif porte est enregistré (rien n'est en création). */
  let allSaved: ReturnType<typeof signal<boolean>>;
  let ref: { close: ReturnType<typeof vi.fn> };

  async function render(data: EditObjectiveSheetData) {
    allSaved = signal(true);
    store = { editObjective: vi.fn(), objectiveDetail: () => ({ objective: { allSaved: allSaved() } }) };
    ref = { close: vi.fn() };
    TestBed.configureTestingModule({
      imports: [EditObjectiveSheet],
      providers: [
        { provide: DIALOG_DATA, useValue: data },
        { provide: DialogRef, useValue: ref },
        { provide: ObjectiveStore, useValue: store },
      ],
    });
    fixture = TestBed.createComponent(EditObjectiveSheet);
    fixture.detectChanges();
    await fixture.whenStable();
    element = fixture.nativeElement as HTMLElement;
  }

  beforeEach(() => render(DATA));

  const controls = () => [...element.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[eSaisie]')];
  const fill = (index: number, value: string) => {
    const control = controls()[index];
    control.value = value;
    control.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const submit = async () => {
    element.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
  };
  /** Une date commencée et pas finie : le navigateur rend un champ vide, et le signale (validity.badInput). */
  const leaveIncomplete = (index: number) => {
    const control = controls()[index];
    Object.defineProperty(control, 'validity', { configurable: true, value: { badInput: true } });
    fill(index, '');
  };
  const horizonField = () => element.querySelectorAll<HTMLElement>('.e-champ')[3];

  it("préremplit le titre, la description, le pourquoi et l'horizon", () => {
    expect(element.querySelector('.e-feuille__titre')?.textContent?.trim()).toBe("Modifier l'objectif");
    expect(controls().map((control) => control.value)).toEqual([
      'Courir un semi-marathon en mai',
      'Trois sorties par semaine.',
      'Pour me prouver que je peux tenir.',
      '2027-05-15',
    ]);
    const labels = [...element.querySelectorAll('.e-champ__libelle')].map((label) => label.textContent);
    expect(labels[0]).toContain('Ce que tu veux construire');
    expect(labels[2]).toContain('Pourquoi ça compte pour toi');
    expect(labels[3]).toContain('Pour quand');
  });

  it("enregistre par le store, avec une date locale, et se ferme tout de suite", async () => {
    fill(0, ' Semi-marathon de Paris ');
    fill(3, '2027-06-01');
    await submit();
    expect(store.editObjective).toHaveBeenCalledTimes(1);
    const input = store.editObjective.mock.calls[0][0];
    expect(input).toEqual({
      id: 'obj-1',
      title: 'Semi-marathon de Paris',
      description: 'Trois sorties par semaine.',
      why: 'Pour me prouver que je peux tenir.',
      dueDate: expect.any(Date),
    });
    expect([input.dueDate.getFullYear(), input.dueDate.getMonth(), input.dueDate.getDate()]).toEqual([2027, 5, 1]);
    expect(ref.close).toHaveBeenCalled();
  });

  it('efface une description ou un pourquoi laissés vides', async () => {
    fill(1, '  ');
    fill(2, '');
    await submit();
    // Une chaîne vide efface le champ en base ; undefined l'aurait laissé tel quel
    expect(store.editObjective).toHaveBeenCalledWith({
      id: 'obj-1',
      title: 'Courir un semi-marathon en mai',
      description: '',
      why: '',
      // L'horizon n'a pas été touché : il reste tel quel, aucune commande ne part pour lui.
      dueDate: undefined,
    });
    expect(store.editObjective.mock.calls[0][0].dueDate).toBeUndefined();
    expect(ref.close).toHaveBeenCalled();
  });

  it("retire l'horizon quand son champ est vidé", async () => {
    // L'horizon est facultatif, et l'aide dit comment le retirer.
    expect(element.querySelectorAll('.e-champ__libelle')[3].textContent).toContain('facultatif');
    expect(horizonField().textContent).toContain(OBJECTIVE_HORIZON_REMOVAL_HELP);

    fill(3, '');
    await submit();
    expect(store.editObjective).toHaveBeenCalledTimes(1);
    expect(store.editObjective.mock.calls[0][0]).toEqual({
      id: 'obj-1',
      title: 'Courir un semi-marathon en mai',
      description: 'Trois sorties par semaine.',
      why: 'Pour me prouver que je peux tenir.',
      dueDate: null,
    });
    expect(store.editObjective.mock.calls[0][0].dueDate).toBeNull();
    expect(ref.close).toHaveBeenCalled();
  });

  it("une date laissée incomplète n'est pas un horizon retiré : la feuille le dit et n'enregistre rien", async () => {
    leaveIncomplete(3);
    await submit();
    expect(store.editObjective).not.toHaveBeenCalled();
    expect(ref.close).not.toHaveBeenCalled();
    expect(horizonField().textContent).toContain("Cette valeur n'est pas lisible. Vérifie ce que tu as écrit.");
  });

  describe('un objectif sans horizon', () => {
    beforeEach(() => {
      TestBed.resetTestingModule();
      return render({ objective: { ...DATA.objective, dueDate: '' } });
    });

    it("n'explique pas comment retirer ce qui n'est pas là", () => {
      expect(controls()[3].value).toBe('');
      expect(horizonField().textContent).toContain(OBJECTIVE_HORIZON_HELP);
      expect(horizonField().textContent).not.toContain(OBJECTIVE_HORIZON_REMOVAL_HELP);
    });

    it("laisse l'horizon comme il est quand autre chose change, et le pose quand une date est choisie", async () => {
      fill(0, 'Semi-marathon');
      await submit();
      expect(store.editObjective.mock.calls[0][0].dueDate).toBeUndefined();

      TestBed.resetTestingModule();
      await render({ objective: { ...DATA.objective, dueDate: '' } });
      fill(3, '2027-06-01');
      await submit();
      const input = store.editObjective.mock.calls[0][0];
      expect([input.dueDate.getFullYear(), input.dueDate.getMonth(), input.dueDate.getDate()]).toEqual([2027, 5, 1]);
    });
  });

  it("se ferme sans rien envoyer quand rien n'a changé", async () => {
    await submit();
    expect(store.editObjective).not.toHaveBeenCalled();
    expect(ref.close).toHaveBeenCalled();
  });

  it('refuse un titre blanc, et dit quoi faire', async () => {
    fill(0, '   ');
    await submit();
    expect(store.editObjective).not.toHaveBeenCalled();
    expect(ref.close).not.toHaveBeenCalled();
    expect(element.textContent).toContain(OBJECTIVE_TITLE_REQUIRED);
  });

  it('« Annuler » ferme sans rien enregistrer', () => {
    [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Annuler')?.click();
    expect(ref.close).toHaveBeenCalledWith();
    expect(store.editObjective).not.toHaveBeenCalled();
  });

  it("garde l'effacement à son pied, discret, sous un filet : il ferme la feuille sans rien enregistrer", () => {
    const pied = element.querySelector<HTMLElement>('.e-feuille__pied');
    expect(pied?.textContent?.replace(/\s+/g, ' ').trim()).toBe("Cet objectif n'a plus sa place ? Effacer l'objectif");
    const erase = pied?.querySelector<HTMLButtonElement>('button');
    // Un mot nu et doux : rien ne pousse à effacer, et ce n'est jamais l'encre ni le sceau.
    expect(erase?.classList).toContain('e-btn--nu');
    expect(erase?.classList).toContain('e-btn--doux');
    expect(element.querySelectorAll('.e-btn--encre')).toHaveLength(0);
    erase?.click();
    expect(ref.close).toHaveBeenCalledWith('erase');
    expect(store.editObjective).not.toHaveBeenCalled();
  });

  it("n'ouvre pas l'effacement tant qu'une étape ou un pas de l'objectif est en création", () => {
    allSaved.set(false);
    fixture.detectChanges();
    const erase = element.querySelector<HTMLButtonElement>('.e-feuille__pied button');
    expect(erase?.getAttribute('aria-disabled')).toBe('true');
    erase?.click();
    expect(ref.close).not.toHaveBeenCalled();
  });

  it("n'a pas de sceau et parle dans la voix d'Empreinte", () => {
    expect(element.querySelectorAll('.e-btn--sceau')).toHaveLength(0);
    for (const value of [element.textContent ?? '', OBJECTIVE_TITLE_REQUIRED, OBJECTIVE_HORIZON_HELP, OBJECTIVE_HORIZON_REMOVAL_HELP]) {
      expect(motsAEviter(value)).toEqual([]);
      expect(voiceIssues(value)).toEqual([]);
    }
  });
});
