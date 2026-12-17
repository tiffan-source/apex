import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { DIALOG_DATA, DialogRef } from '@angular/cdk/dialog';
import { FormField, FormRoot, form } from '@angular/forms/signals';
import { EBouton } from '@empreinte-studio/angular/bouton';
import { EChamp, ESaisie, ETailleAuto } from '@empreinte-studio/angular/champ';
import { EFeuille, EFeuilleActions } from '@empreinte-studio/angular/feuille';
import { ObjectiveStore } from '../../../chore/stores/objective.store';
import { dueDateChange, toDateInputValue } from '../../../chore/mapper/date-input.mapper';
import { limitText, requireText } from './sheet-validation';

/** Ce que la feuille « Modifier l'étape » reçoit : l'étape telle qu'elle est affichée. */
export type EditStageSheetData = {
  stage: {
    id: string;
    title: string;
    description: string;
    /** L'échéance au format ISO, ou vide. */
    dueDate: string;
  };
};

/** Le message d'un nom d'étape vide. */
export const STAGE_TITLE_TO_SAVE_REQUIRED = "Donne un nom à cette étape pour l'enregistrer.";
/** L'aide du champ « Pour quand » ; avec une échéance déjà posée, elle dit aussi comment la retirer. */
export const STAGE_DUE_DATE_HELP = "L'échéance de cette étape, même approximative.";
export const STAGE_DUE_DATE_REMOVAL_HELP = 'Vide le champ pour la retirer.';

/**
 * La feuille « Modifier l'étape » : son nom, quelques mots et son échéance. Une étape est un
 * sous-objectif : l'enregistrement passe par editObjective, de façon optimiste, et seulement si
 * quelque chose a changé. La description et l'échéance s'effacent en vidant leur champ (une date laissée
 * incomplète n'est pas un champ vidé : la feuille la signale et n'enregistre rien).
 */
@Component({
  selector: 'app-edit-stage-sheet',
  imports: [FormField, FormRoot, EFeuille, EFeuilleActions, EChamp, ESaisie, ETailleAuto, EBouton],
  templateUrl: './edit-stage-sheet.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EditStageSheet {
  private readonly data = inject<EditStageSheetData>(DIALOG_DATA);
  private readonly store = inject(ObjectiveStore);
  protected readonly ref = inject<DialogRef<void, EditStageSheet>>(DialogRef);

  private readonly initialDueDate = toDateInputValue(this.data.stage.dueDate);
  protected readonly dueDateHelp = this.initialDueDate
    ? `${STAGE_DUE_DATE_HELP} ${STAGE_DUE_DATE_REMOVAL_HELP}`
    : STAGE_DUE_DATE_HELP;

  protected readonly model = signal({
    title: this.data.stage.title,
    description: this.data.stage.description,
    dueDate: this.initialDueDate,
  });

  protected readonly fields = form(
    this.model,
    (path) => {
      requireText(path.title, STAGE_TITLE_TO_SAVE_REQUIRED);
      limitText(path.title, 'title');
      limitText(path.description, 'longText');
    },
    { submission: { action: async () => this.save() } },
  );

  private save(): void {
    const stage = this.data.stage;
    const { dueDate } = this.model();
    const title = this.model().title.trim();
    // Une chaîne vide efface la description ; undefined la laisserait telle quelle en base.
    const description = this.model().description.trim();
    const changed = title !== stage.title || description !== stage.description || dueDate !== this.initialDueDate;
    if (changed) {
      // L'échéance : inchangée, une autre date, ou retirée (le champ vidé).
      this.store.editObjective({ id: stage.id, title, description, dueDate: dueDateChange(dueDate, this.initialDueDate) });
    }
    this.ref.close();
  }
}
