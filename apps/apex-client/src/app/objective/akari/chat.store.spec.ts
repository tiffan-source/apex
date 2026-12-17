import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, throwError } from 'rxjs';
import { SessionStore } from '../../../chore/stores/session.store';
import { AnnoncesStore } from '../../../chore/stores/annonces.store';
import { AkariWritesStore } from '../../../chore/stores/akari-writes.store';
import { isTemporaryId } from '../../../chore/stores/utils/map-optimistique-id';
import { AssistantApi } from '../../../chore/api/assistant.api';
import { ApiError } from '../../../chore/api/api-error';
import type {
  AkariQuotaDetails,
  AssistantEvent,
  ConversationResponse,
  ToolCall,
  WorkflowActivity,
  WorkflowActivityStep,
  WorkflowState,
} from '../../../chore/api/api.models';
import { FAILURE_REPORTS, voiceIssues } from '../../../chore/constants/messages.constante';
import { AKARI_STATUS } from './activity.mapper';
import {
  AKARI_POLL_INTERVAL,
  AKARI_REPLIED,
  AKARI_REPORTS,
  ChatStore,
  LONGEST_TIMER_DELAY,
  akariFailureReport,
  giveBackToDraft,
  isAccountRefusal,
  sendFailureReport,
} from './chat.store';
import { AKARI_CLOSED, akariQuotaPhrase } from './quota.mapper';

/*
 * La conversation avec Akari, API simulée : historique, envoi optimiste, interrogation de l'état toutes les
 * secondes, demande d'accord, écriture acceptée confiée à AkariWritesStore, pannes, annonces, ce que le compte
 * ne permet pas (quota, accès), la zone de réponse, et le flux de l'assistant (un tour joué ailleurs).
 */

const STAGE_CALL: ToolCall = { id: 'call-1', name: 'createSubObjective', arguments: { parentObjectiveId: 'semi', title: 'Portfolio' } };
const TASK_CALL: ToolCall = {
  id: 'call-2',
  name: 'createTask',
  arguments: { objectiveId: 'endurance', title: 'Courir 10 km', importance: 3, urgency: 2 },
};

/** Un état du workflow tel que l'API le rend : au repos par défaut. */
const ready = (overrides: Partial<WorkflowState> = {}): WorkflowState => ({
  objectiveId: 'semi',
  status: 'ready',
  activity: null,
  pendingToolCall: null,
  lastRegisteredMessage: null,
  lastError: null,
  ...overrides,
});
/** Ce que fait Akari : une étape, par défaut au premier passage par l'IA, sans rien de fait avant. */
const activity = (step: WorkflowActivityStep, overrides: Partial<WorkflowActivity> = {}): WorkflowActivity => ({
  step,
  elapsedMs: 0,
  round: 1,
  done: [],
  ...overrides,
});
const processing = (step: WorkflowActivityStep, overrides: Partial<WorkflowState> = {}) =>
  ready({ status: 'processing', activity: activity(step), ...overrides });
const asking = (call: ToolCall) =>
  ready({ status: 'awaiting-permission', activity: activity('awaiting-permission'), pendingToolCall: call });
const registered = (id: string, sender: string, content: string) => ({ id, sender, content, createdAt: new Date().toISOString() });

function setup() {
  let state = ready();
  const assistant = {
    conversation: vi.fn().mockResolvedValue({
      id: 'c1',
      messages: [
        { id: 'm2', sender: 'AI', content: 'Bonjour.', createdAt: new Date(2026, 9, 20, 10).toISOString() },
        { id: 'm1', sender: 'u1', content: 'Salut.', createdAt: new Date(2026, 9, 20, 9).toISOString() },
      ],
    }),
    state: vi.fn(async () => state),
    sendMessage: vi.fn(async () => state),
    respondToPermission: vi.fn(async () => state),
    // Le flux de l'assistant : chaque abonnement est une connexion, que le test fait parler (`announce`).
    events: vi.fn(
      (objectiveId: string) =>
        new Observable<AssistantEvent>((subscriber) => {
          streams.opened.push(objectiveId);
          const listening = announced.subscribe(subscriber);
          return () => {
            streams.closed.push(objectiveId);
            listening.unsubscribe();
          };
        }),
    ),
  };
  const announced = new Subject<AssistantEvent>();
  const streams = { opened: [] as string[], closed: [] as string[] };
  const akariWrites = { reloadAfterWrite: vi.fn(), reloadAfterTurnElsewhere: vi.fn() };
  const annonces = { annoncer: vi.fn(), signaler: vi.fn(), retirer: vi.fn() };
  // Les rôles du compte n'ont pas changé, sauf dans les tests qui le disent.
  const session = { isAuthenticated: signal(true), renewRoles: vi.fn(async () => false) };

  TestBed.configureTestingModule({
    providers: [
      ChatStore,
      { provide: SessionStore, useValue: session },
      { provide: AssistantApi, useValue: assistant },
      { provide: AkariWritesStore, useValue: akariWrites },
      { provide: AnnoncesStore, useValue: annonces },
    ],
  });

  return {
    store: TestBed.inject(ChatStore),
    assistant,
    akariWrites,
    annonces,
    session,
    setState: (next: WorkflowState) => (state = next),
    /** Les connexions au flux : ouvertes, fermées, dans l'ordre. */
    streams,
    /** Le flux de l'assistant annonce. */
    announce: (event: AssistantEvent) => announced.next(event),
  };
}

/** Avance le temps (interrogation toutes les secondes) en laissant les promesses se résoudre. */
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

describe('ChatStore : l’historique', () => {
  it('charge les messages de l’objectif, dans l’ordre ; « AI » est Akari, tout autre expéditeur la personne', async () => {
    const { store, assistant } = setup();
    expect(store.historyLoaded()).toBe(false);

    store.loadChatHistory({ objectifId: 'semi' });
    expect(store.isLoading()).toBe(true);
    await tick();

    expect(assistant.conversation).toHaveBeenCalledWith('semi');
    expect(store.isLoading()).toBe(false);
    expect(store.historyLoaded()).toBe(true);
    expect(store.orderLatestMessages().map((m) => [m.id, m.sender])).toEqual([
      ['m1', 'user'],
      ['m2', 'assistant'],
    ]);
  });

  it('signale une conversation introuvable, sans message technique', async () => {
    const { store, assistant, annonces } = setup();
    assistant.conversation.mockRejectedValue(new ApiError('CONVERSATION_NOT_FOUND', 404, 'No conversation found for reference semi'));
    store.loadChatHistory({ objectifId: 'semi' });
    await tick();
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.loadConversation);
    expect(store.historyLoaded()).toBe(true);
    expect(store.isLoading()).toBe(false);
  });

  it('réessaie une panne passagère avant de rien signaler', async () => {
    const { store, assistant, annonces } = setup();
    assistant.conversation.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    store.loadChatHistory({ objectifId: 'semi' });
    await tick();
    expect(store.isLoading()).toBe(true);

    await tick(1000);
    expect(assistant.conversation).toHaveBeenCalledTimes(2);
    expect(store.historyLoaded()).toBe(true);
    expect(store.messages()).toHaveLength(2);
    expect(annonces.signaler).not.toHaveBeenCalled();
  });

  it('signale une panne qui dure, au bout de quelques essais', async () => {
    const { store, assistant, annonces } = setup();
    assistant.conversation.mockRejectedValue(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    store.loadChatHistory({ objectifId: 'semi' });
    await tick(1000 + 2000 + 4000 + 8000);
    expect(assistant.conversation).toHaveBeenCalledTimes(5);
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.loadConversation);
    expect(store.historyLoaded()).toBe(true);
  });
});

describe('ChatStore : le workflow', () => {
  it('lit l’état à l’ouverture, sans annoncer l’ancien dernier message, et s’arrête au repos', async () => {
    const { store, assistant, annonces, setState } = setup();
    setState(ready({ lastRegisteredMessage: registered('m2', 'AI', 'Bonjour.') }));

    store.initWorkflow('semi');
    expect(store.canSendMessage()).toBe(false);
    await tick();
    expect(assistant.state).toHaveBeenCalledWith('semi');
    expect(store.canSendMessage()).toBe(true);
    expect(store.isStreaming()).toBe(false);
    expect(annonces.annoncer).not.toHaveBeenCalled();

    await tick(3 * AKARI_POLL_INTERVAL);
    expect(assistant.state).toHaveBeenCalledTimes(1);
  });

  it('suit un tour interrompu que le serveur a repris, jusqu’à la réponse', async () => {
    const { store, annonces, setState } = setup();
    setState(processing('thinking'));
    store.initWorkflow('semi');
    await tick();
    expect(store.isStreaming()).toBe(true);
    expect(store.canSendMessage()).toBe(false);

    setState(ready({ lastRegisteredMessage: registered('m3', 'AI', 'Me revoilà.') }));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.canSendMessage()).toBe(true);
    expect(annonces.annoncer).toHaveBeenCalledWith(AKARI_REPLIED);
  });

  it('signale un workflow qu’on ne peut pas lire', async () => {
    const { store, assistant, annonces } = setup();
    assistant.state.mockRejectedValue(new ApiError('CONVERSATION_NOT_FOUND', 404, 'No conversation found for reference semi'));
    store.initWorkflow('semi');
    await tick();
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.startConversation);
    expect(store.canSendMessage()).toBe(false);
    // Un refus ne se réessaie pas.
    expect(assistant.state).toHaveBeenCalledTimes(1);
  });

  it('réessaie une panne passagère (serveur qui se réveille) sans rien signaler', async () => {
    const { store, assistant, annonces } = setup();
    assistant.state.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    store.initWorkflow('semi');
    await tick();
    expect(store.canSendMessage()).toBe(false);

    await tick(AKARI_POLL_INTERVAL);
    expect(assistant.state).toHaveBeenCalledTimes(2);
    expect(store.canSendMessage()).toBe(true);
    expect(annonces.signaler).not.toHaveBeenCalled();
  });

  it('une panne qui dure : la personne est prévenue, l’interrogation continue, la note s’en va quand le serveur répond', async () => {
    const { store, assistant, annonces } = setup();
    assistant.state.mockRejectedValue(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    store.initWorkflow('semi');

    // Essais à 0 s, 1 s, 3 s et 7 s (1 s, 2 s, 4 s d'écart) : au quatrième nouvel essai, la personne l'apprend.
    await tick(6000);
    expect(annonces.signaler).not.toHaveBeenCalled();
    await tick(1000);
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.unreachable);
    expect(annonces.retirer).not.toHaveBeenCalled();

    assistant.state.mockResolvedValue(ready());
    await tick(8000);
    expect(assistant.state).toHaveBeenCalledTimes(5);
    expect(annonces.retirer).toHaveBeenCalledWith(AKARI_REPORTS.unreachable);
    expect(store.canSendMessage()).toBe(true);
  });

  it('envoie, montre ce que fait Akari, puis annonce sa réponse', async () => {
    const { store, assistant, annonces, setState } = setup();
    store.initWorkflow('semi');
    await tick();

    setState(processing('saving-message'));
    store.sendMessageToAi({ message: 'On commence ?', objectiveId: 'semi' });
    // Le message de la personne s'affiche tout de suite, avec un id temporaire ; un second envoi attend.
    expect(store.messages()).toHaveLength(1);
    expect(isTemporaryId(store.messages()[0].id)).toBe(true);
    expect(store.canSendMessage()).toBe(false);
    expect(store.processingStatus()).toBe('Akari note ton message…');
    await tick();

    expect(assistant.sendMessage).toHaveBeenCalledWith('semi', 'On commence ?');
    expect(store.isStreaming()).toBe(true);
    expect(store.canSendMessage()).toBe(false);
    expect(store.processingStatus()).toBe(AKARI_STATUS['saving-message']);

    // Le workflow a enregistré le message : l'id temporaire est remplacé.
    setState(processing('thinking', { lastRegisteredMessage: registered('m1', 'u1', 'On commence ?') }));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.messages().map((m) => m.id)).toEqual(['m1']);
    expect(store.processingStatus()).toBe('Akari réfléchit…');

    setState(processing('reading'));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.processingStatus()).toBe('Akari regarde ton objectif…');

    setState(ready({ lastRegisteredMessage: registered('m2', 'AI', 'Voici 4 étapes.') }));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.messages().map((m) => [m.id, m.sender])).toEqual([
      ['m1', 'user'],
      ['m2', 'assistant'],
    ]);
    expect(store.isStreaming()).toBe(false);
    expect(store.canSendMessage()).toBe(true);
    expect(annonces.annoncer).toHaveBeenCalledWith(AKARI_REPLIED);

    // Au repos, l'interrogation s'arrête : plus aucune requête, rien n'est ajouté.
    const reads = assistant.state.mock.calls.length;
    await tick(3 * AKARI_POLL_INTERVAL);
    expect(assistant.state).toHaveBeenCalledTimes(reads);
    expect(store.messages()).toHaveLength(2);
  });

  it('demande l’accord, puis confie l’étape acceptée à AkariWritesStore, qui recharge l’arête dès qu’elle est écrite', async () => {
    const { store, assistant, akariWrites, setState } = setup();
    store.initWorkflow('semi');
    await tick();

    setState(asking(STAGE_CALL));
    store.sendMessageToAi({ message: 'Propose-moi des étapes.', objectiveId: 'semi' });
    await tick();

    expect(store.isAwaitingPermission()).toBe(true);
    expect(store.isStreaming()).toBe(false);
    expect(store.permissionRequest()).toEqual({ kind: 'stage', title: 'Portfolio', parentId: 'semi' });

    setState(processing('reviewing'));
    store.respondToPermission(true);
    // La demande quitte l'écran tout de suite ; la réponse part avec l'id de l'outil.
    expect(store.isAwaitingPermission()).toBe(false);
    expect(assistant.respondToPermission).toHaveBeenCalledWith('semi', true, 'call-1');
    expect(akariWrites.reloadAfterWrite).toHaveBeenCalledTimes(1);
    const [{ objectiveId, answered }] = akariWrites.reloadAfterWrite.mock.calls[0];
    expect(objectiveId).toBe('semi');
    // La réponse de l'API à l'accord, partagée : AkariWritesStore attend qu'elle arrive avant d'interroger l'état.
    expect(typeof answered.then).toBe('function');

    setState(ready());
    await tick(AKARI_POLL_INTERVAL);
    expect(akariWrites.reloadAfterWrite).toHaveBeenCalledTimes(1);
    expect(store.canSendMessage()).toBe(true);
  });

  it('ne confie rien quand la personne refuse', async () => {
    const { store, assistant, akariWrites, setState } = setup();
    store.initWorkflow('semi');
    await tick();
    setState(asking(TASK_CALL));
    store.sendMessageToAi({ message: 'Un pas ?', objectiveId: 'semi' });
    await tick();
    expect(store.permissionRequest()).toEqual({ kind: 'task', title: 'Courir 10 km', objectiveId: 'endurance' });

    setState(ready());
    store.respondToPermission(false);
    expect(assistant.respondToPermission).toHaveBeenCalledWith('semi', false, 'call-2');
    await tick(AKARI_POLL_INTERVAL);
    expect(akariWrites.reloadAfterWrite).not.toHaveBeenCalled();
  });

  it('une demande qui avait déjà sa réponse (un autre onglet) relit l’état sans rien signaler', async () => {
    const { store, assistant, annonces, setState } = setup();
    setState(asking(STAGE_CALL));
    store.initWorkflow('semi');
    await tick();

    assistant.respondToPermission.mockRejectedValueOnce(new ApiError('NO_PENDING_PERMISSION', 409, 'No pending permission'));
    setState(ready());
    store.respondToPermission(true);
    await tick();

    expect(annonces.signaler).not.toHaveBeenCalled();
    expect(store.canSendMessage()).toBe(true);
  });

  it('un envoi resté sans réponse que le serveur a reçu : le message reste en attente, puis prend son id', async () => {
    const { store, assistant, annonces, setState } = setup();
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValue(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));

    // La réponse s'est perdue, mais le tour a commencé sur le serveur.
    setState(processing('thinking'));
    store.sendMessageToAi({ message: 'On commence ?', objectiveId: 'semi' });
    await tick();
    expect(store.messages()).toHaveLength(1);
    expect(isTemporaryId(store.messages()[0].id)).toBe(true);
    expect(store.isStreaming()).toBe(true);

    assistant.conversation.mockResolvedValueOnce({
      id: 'c1',
      messages: [
        { id: 'm9', sender: 'u1', content: 'On commence ?', createdAt: new Date().toISOString() },
        { id: 'm10', sender: 'AI', content: 'Allons-y.', createdAt: new Date().toISOString() },
      ],
    });
    setState(ready({ lastRegisteredMessage: registered('m10', 'AI', 'Allons-y.') }));
    await tick(AKARI_POLL_INTERVAL);

    expect(store.orderLatestMessages().map((m) => m.id)).toEqual(['m9', 'm10']);
    expect(annonces.signaler).not.toHaveBeenCalled();
    expect(store.canSendMessage()).toBe(true);
  });

  it('un envoi resté sans réponse que le serveur n’a pas reçu : le message quitte la conversation, la personne le sait', async () => {
    const { store, assistant, annonces, setState } = setup();
    // La panne d'un tour plus ancien, que l'état rend encore : elle n'est pas redite.
    setState(ready({ lastError: { code: 'AI_PROVIDER_UNAVAILABLE', step: 'SendingPromptToAI', at: '2026-10-20T09:00:00.000Z' } }));
    store.loadChatHistory({ objectifId: 'semi' });
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValue(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));

    store.sendMessageToAi({ message: 'Salut.', objectiveId: 'semi' });
    await tick();

    // La conversation relue n'a que l'ancien « Salut. », déjà affiché : le nouveau n'est pas arrivé.
    expect(store.orderLatestMessages().map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.notSent);
    // Il revient dans la zone de réponse : la personne n'a pas à le réécrire.
    expect(store.draft()).toBe('Salut.');
    expect(annonces.signaler).not.toHaveBeenCalledWith(AKARI_REPORTS.turnInterrupted);
    expect(store.isStreaming()).toBe(false);
    expect(store.canSendMessage()).toBe(true);
  });

  it('un message envoyé pendant la relecture n’est ni doublé ni signalé perdu ; seul celui qui n’est pas arrivé l’est', async () => {
    const { store, assistant, annonces, setState } = setup();
    store.initWorkflow('semi');
    await tick();

    // « Premier » reste sans réponse et n'arrive pas ; la relecture de fin de tour bute une fois sur le réseau.
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    assistant.conversation
      .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'))
      .mockResolvedValueOnce({ id: 'c1', messages: [{ id: 'm5', sender: 'u1', content: 'Second', createdAt: new Date().toISOString() }] });
    store.sendMessageToAi({ message: 'Premier', objectiveId: 'semi' });
    await tick();
    expect(store.canSendMessage()).toBe(true);

    // Pendant que la relecture attend, « Second » part ; le serveur l'enregistre (m5) avant qu'elle reprenne.
    setState(processing('saving-message'));
    store.sendMessageToAi({ message: 'Second', objectiveId: 'semi' });
    await tick(1000);
    expect(store.messages().map((m) => m.id)).toEqual(['m5']);

    setState(ready({ lastRegisteredMessage: registered('m6', 'AI', 'Bien reçu.') }));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.orderLatestMessages().map((m) => m.id)).toEqual(['m5', 'm6']);
    expect(annonces.signaler.mock.calls).toEqual([[AKARI_REPORTS.notSent]]);
  });

  it('une relecture refusée laisse le message en attente et le dit', async () => {
    const { store, assistant, annonces } = setup();
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    assistant.conversation.mockRejectedValueOnce(new ApiError('CONVERSATION_NOT_FOUND', 404, 'No conversation found for reference semi'));

    store.sendMessageToAi({ message: 'Oui', objectiveId: 'semi' });
    await tick();

    expect(store.messages()).toHaveLength(1);
    expect(isTemporaryId(store.messages()[0].id)).toBe(true);
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.loadConversation);
  });

  it('une réponse à une demande d’accord restée sans réponse du serveur : la demande revient, sans note', async () => {
    const { store, assistant, annonces, setState } = setup();
    setState(asking(STAGE_CALL));
    store.initWorkflow('semi');
    await tick();

    assistant.respondToPermission.mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Http failure response'));
    store.respondToPermission(true);
    expect(store.isAwaitingPermission()).toBe(false);
    await tick();

    expect(store.isAwaitingPermission()).toBe(true);
    expect(annonces.signaler).not.toHaveBeenCalled();
  });

  it('une réponse à une demande d’accord en panne sur le serveur : la personne peut réessayer', async () => {
    const { store, assistant, annonces, setState } = setup();
    setState(asking(STAGE_CALL));
    store.initWorkflow('semi');
    await tick();

    assistant.respondToPermission.mockRejectedValueOnce(new ApiError('UNKNOWN_ERROR', 500, 'Internal error'));
    store.respondToPermission(true);
    await tick();

    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.turnInterrupted);
    expect(store.isAwaitingPermission()).toBe(true);
  });

  it('un message refusé (trop long) est retiré, la phrase le dit, sans redire une panne plus ancienne', async () => {
    const { store, assistant, annonces, setState } = setup();
    setState(ready({ lastError: { code: 'AI_PROVIDER_UNAVAILABLE', step: 'SendingPromptToAI', at: '2026-10-20T09:00:00.000Z' } }));
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValue(new ApiError('VALIDATION_ERROR', 400, 'Invalid request'));

    store.sendMessageToAi({ message: 'Un très long message', objectiveId: 'semi' });
    await tick();

    expect(store.messages()).toEqual([]);
    expect(annonces.signaler.mock.calls).toEqual([[AKARI_REPORTS.messageTooLong]]);
    expect(store.canSendMessage()).toBe(true);
    // Il revient dans la zone de réponse, à raccourcir.
    expect(store.draft()).toBe('Un très long message');
  });

  it('un tour déjà en cours ailleurs : le message est retiré, la phrase le dit, et l’état réel est suivi', async () => {
    const { store, assistant, annonces, setState } = setup();
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValue(new ApiError('WORKFLOW_BUSY', 409, 'Workflow busy'));
    setState(processing('thinking'));

    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();

    expect(store.messages()).toEqual([]);
    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.busy);
    expect(store.isStreaming()).toBe(true);
    expect(store.canSendMessage()).toBe(false);

    setState(ready());
    await tick(AKARI_POLL_INTERVAL);
    expect(store.canSendMessage()).toBe(true);
  });

  it('un tour arrêté par une panne sur le serveur : la personne peut réessayer, son message reprend son id', async () => {
    const { store, assistant, annonces, setState } = setup();
    store.initWorkflow('semi');
    await tick();

    setState(processing('saving-message'));
    store.sendMessageToAi({ message: 'On commence ?', objectiveId: 'semi' });
    await tick();

    // L'interrogation n'a pas vu le message enregistré : à la fin du tour, la conversation est relue.
    assistant.conversation.mockResolvedValueOnce({
      id: 'c1',
      messages: [{ id: 'm9', sender: 'u1', content: 'On commence ?', createdAt: new Date().toISOString() }],
    });
    setState(ready({ lastError: { code: 'AI_PROVIDER_UNAVAILABLE', step: 'SendingPromptToAI', at: new Date().toISOString() } }));
    await tick(AKARI_POLL_INTERVAL);

    expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.turnInterrupted);
    expect(store.canSendMessage()).toBe(true);
    expect(store.messages().map((m) => m.id)).toEqual(['m9']);
  });
});

describe('ChatStore : ce que le compte ne permet pas', () => {
  /** Le refus arrive le jeudi 17 décembre 2026 à 10 h UTC. */
  const NOW = new Date('2026-12-17T10:00:00.000Z');
  const TOTAL: AkariQuotaDetails = { limit: 3, used: 3, window: 'total', resetsAt: null };
  const DAILY: AkariQuotaDetails = { limit: 10, used: 10, window: 'day', resetsAt: '2026-12-18T00:00:00.000Z' };
  const MONTHLY: AkariQuotaDetails = { limit: 50, used: 50, window: 'month', resetsAt: '2027-01-17T00:00:00.000Z' };
  const quotaExceeded = (details: Record<string, unknown> | null) =>
    new ApiError('AKARI_QUOTA_EXCEEDED', 403, 'Akari quota exceeded', [], details);

  /** L'écran ouvert sur l'objectif, Akari prêt. */
  async function opened() {
    vi.setSystemTime(NOW);
    const context = setup();
    context.store.initWorkflow('semi');
    await tick();
    return context;
  }

  it('quota atteint : Akari le dit dans le fil avec sa limite, sans note de panne, et le message revient dans la zone de réponse', async () => {
    const { store, assistant, annonces } = await opened();
    assistant.sendMessage.mockRejectedValue(quotaExceeded(TOTAL));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    const phrase = 'Ton compte me permet 3 réponses, et je te les ai données.';
    expect(store.quotaRefusal()).toBe(phrase);
    // Le fil n'est pas lu à voix haute : la phrase est annoncée, sans la note des pannes.
    expect(annonces.annoncer).toHaveBeenCalledWith(phrase);
    expect(annonces.signaler).not.toHaveBeenCalled();
    expect(store.messages()).toEqual([]);
    expect(store.draft()).toBe('Et ensuite ?');
    // La zone de réponse reste ouverte : le serveur est seul juge du prochain envoi.
    expect(store.isStreaming()).toBe(false);
    expect(store.canSendMessage()).toBe(true);
  });

  it('le refus d’un compte n’est pas une panne : rien n’est écrit dans la console, contrairement à un autre refus', async () => {
    const { store, assistant } = await opened();
    const written = vi.mocked(console.error);
    written.mockClear();

    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(TOTAL));
    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('FORBIDDEN', 403, 'Forbidden'));
    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();
    expect(written).not.toHaveBeenCalled();

    const busy = new ApiError('WORKFLOW_BUSY', 409, 'Workflow busy');
    assistant.sendMessage.mockRejectedValueOnce(busy);
    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();
    expect(written).toHaveBeenCalledWith(busy);
  });

  it('dit la fenêtre et le moment où le quota se relève', async () => {
    const { store, assistant } = await opened();
    assistant.sendMessage.mockRejectedValue(quotaExceeded(DAILY));

    store.sendMessageToAi({ message: 'Encore une question', objectiveId: 'semi' });
    await tick();

    expect(store.quotaRefusal()).toBe(akariQuotaPhrase(DAILY, NOW));
    expect(store.quotaRefusal()).toMatch(/^Ton compte me permet 10 réponses par jour, et je te les ai données\. Je te retrouve .+\.$/);
  });

  it('aucun accès (FORBIDDEN), ou un détail illisible : le compte ne permet pas de répondre, sans parler de connexion', async () => {
    const { store, assistant, annonces } = await opened();
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('FORBIDDEN', 403, 'Forbidden'));
    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();
    expect(store.quotaRefusal()).toBe(AKARI_CLOSED);
    expect(annonces.signaler).not.toHaveBeenCalled();

    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded({ limit: 'trois' }));
    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();
    expect(store.quotaRefusal()).toBe(AKARI_CLOSED);
    expect(annonces.annoncer).toHaveBeenCalledTimes(2);
  });

  it('un message accepté retire la réplique : le compte permet de nouveau d’écrire', async () => {
    const { store, assistant, setState } = await opened();
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(TOTAL));
    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();
    expect(store.quotaRefusal()).not.toBeNull();

    // La règle a été relevée dans Firestore, ou le compte a changé de rôle : le même message passe.
    setState(processing('saving-message'));
    store.writeDraft('');
    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    expect(store.quotaRefusal()).toBeNull();
    expect(store.isStreaming()).toBe(true);
    expect(store.draft()).toBe('');
  });

  it('la réplique s’en va quand le quota se relève', async () => {
    const { store, assistant } = await opened();
    assistant.sendMessage.mockRejectedValue(quotaExceeded(DAILY));
    store.sendMessageToAi({ message: 'Encore une question', objectiveId: 'semi' });
    await tick();
    expect(store.quotaRefusal()).not.toBeNull();

    // Minuit UTC est dans 14 heures.
    await tick(14 * 3600_000 - 1000);
    expect(store.quotaRefusal()).not.toBeNull();
    await tick(1000);
    expect(store.quotaRefusal()).toBeNull();
  });

  it('un retour trop lointain pour un minuteur du navigateur ne retire pas la réplique tout de suite', async () => {
    const { store, assistant } = await opened();
    // Dans 30 jours : plus que les 2^31 - 1 ms qu'un minuteur sait attendre.
    expect(new Date(MONTHLY.resetsAt as string).getTime() - NOW.getTime()).toBeGreaterThan(LONGEST_TIMER_DELAY);
    assistant.sendMessage.mockRejectedValue(quotaExceeded(MONTHLY));
    store.sendMessageToAi({ message: 'Encore une question', objectiveId: 'semi' });
    await tick();

    await tick(60_000);
    expect(store.quotaRefusal()).toBe(akariQuotaPhrase(MONTHLY, NOW));
  });

  it('un nouveau refus remplace le précédent, et son minuteur', async () => {
    const { store, assistant } = await opened();
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(DAILY));
    store.sendMessageToAi({ message: 'Une question', objectiveId: 'semi' });
    await tick();

    // La règle est passée « au total » entre-temps : plus de retour à attendre.
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(TOTAL));
    store.sendMessageToAi({ message: 'Une question', objectiveId: 'semi' });
    await tick();
    expect(store.quotaRefusal()).toBe('Ton compte me permet 3 réponses, et je te les ai données.');

    await tick(15 * 3600_000);
    expect(store.quotaRefusal()).toBe('Ton compte me permet 3 réponses, et je te les ai données.');
  });

  it('ouvrir un autre objectif repart sans réplique ni brouillon', async () => {
    const { store, assistant } = await opened();
    assistant.sendMessage.mockRejectedValue(quotaExceeded(DAILY));
    store.sendMessageToAi({ message: 'Une question', objectiveId: 'semi' });
    await tick();
    expect(store.draft()).toBe('Une question');

    store.initWorkflow('marathon');
    await tick();
    expect(store.quotaRefusal()).toBeNull();
    expect(store.draft()).toBe('');
  });
});

describe('ChatStore : un refus qui date d’avant un changement de rôle', () => {
  const NOW = new Date('2026-12-17T10:00:00.000Z');
  const quotaExceeded = (details: AkariQuotaDetails) => new ApiError('AKARI_QUOTA_EXCEEDED', 403, 'Akari quota exceeded', [], { ...details });
  const STANDARD: AkariQuotaDetails = { limit: 3, used: 3, window: 'total', resetsAt: null };
  const PREMIUM: AkariQuotaDetails = { limit: 50, used: 50, window: 'month', resetsAt: '2027-01-01T00:00:00.000Z' };

  async function opened() {
    vi.setSystemTime(NOW);
    const context = setup();
    context.store.initWorkflow('semi');
    await tick();
    return context;
  }

  it('renouvelle la session une fois ; sans changement de rôle, le refus est dit et rien ne repart', async () => {
    const { store, assistant, session } = await opened();
    assistant.sendMessage.mockRejectedValue(quotaExceeded(STANDARD));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    expect(session.renewRoles).toHaveBeenCalledTimes(1);
    expect(assistant.sendMessage).toHaveBeenCalledTimes(1);
    expect(store.quotaRefusal()).toBe('Ton compte me permet 3 réponses, et je te les ai données.');
    expect(store.draft()).toBe('Et ensuite ?');
  });

  it('le compte est passé premium : le message repart une fois et passe, sans que la personne ait rien vu', async () => {
    const { store, assistant, session, annonces, setState } = await opened();
    session.renewRoles.mockResolvedValueOnce(true);
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(STANDARD));
    setState(processing('saving-message'));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    expect(assistant.sendMessage).toHaveBeenCalledTimes(2);
    expect(assistant.sendMessage).toHaveBeenLastCalledWith('semi', 'Et ensuite ?');
    expect(store.quotaRefusal()).toBeNull();
    expect(annonces.annoncer).not.toHaveBeenCalled();
    expect(annonces.signaler).not.toHaveBeenCalled();
    // Le message est resté dans le fil, la zone de réponse vide : le tour suit son cours.
    expect(store.messages().map((message) => message.content)).toEqual(['Et ensuite ?']);
    expect(store.draft()).toBe('');
    expect(store.isStreaming()).toBe(true);
  });

  it('pendant ce temps, le message reste affiché, en attente', async () => {
    const { store, assistant, session } = await opened();
    let renewed: (changed: boolean) => void = () => undefined;
    session.renewRoles.mockReturnValueOnce(new Promise<boolean>((resolve) => (renewed = resolve)));
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(STANDARD));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();
    expect(store.messages().map((message) => message.content)).toEqual(['Et ensuite ?']);
    expect(isTemporaryId(store.messages()[0].id)).toBe(true);
    expect(store.isStreaming()).toBe(true);
    expect(store.quotaRefusal()).toBeNull();

    renewed(false);
    await tick();
    expect(store.messages()).toEqual([]);
    expect(store.quotaRefusal()).not.toBeNull();
  });

  it('le nouveau rôle a aussi atteint sa limite : c’est le second refus qui est dit, et rien ne repart une troisième fois', async () => {
    const { store, assistant, session } = await opened();
    session.renewRoles.mockResolvedValueOnce(true);
    assistant.sendMessage.mockRejectedValueOnce(quotaExceeded(STANDARD)).mockRejectedValueOnce(quotaExceeded(PREMIUM));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    expect(assistant.sendMessage).toHaveBeenCalledTimes(2);
    expect(session.renewRoles).toHaveBeenCalledTimes(1);
    expect(store.quotaRefusal()).toBe(akariQuotaPhrase(PREMIUM, NOW));
    expect(store.quotaRefusal()).toContain('50 réponses par mois');
    expect(store.draft()).toBe('Et ensuite ?');
  });

  it('aucun accès (FORBIDDEN) : la session est renouvelée aussi, un rôle a pu être donné', async () => {
    const { store, assistant, session, setState } = await opened();
    session.renewRoles.mockResolvedValueOnce(true);
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('FORBIDDEN', 403, 'Forbidden'));
    setState(processing('saving-message'));

    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();

    expect(assistant.sendMessage).toHaveBeenCalledTimes(2);
    expect(store.quotaRefusal()).toBeNull();
  });

  it('un second envoi resté sans réponse garde le message en attente, comme tout envoi', async () => {
    const { store, assistant, session, annonces, setState } = await opened();
    session.renewRoles.mockResolvedValueOnce(true);
    assistant.sendMessage
      .mockRejectedValueOnce(quotaExceeded(STANDARD))
      .mockRejectedValueOnce(new ApiError('NETWORK_ERROR', 0, 'Failed to fetch'));
    // Le serveur a bien reçu le second envoi : le tour est en cours.
    setState(processing('thinking'));

    store.sendMessageToAi({ message: 'Et ensuite ?', objectiveId: 'semi' });
    await tick();

    expect(store.quotaRefusal()).toBeNull();
    expect(annonces.annoncer).not.toHaveBeenCalled();
    expect(annonces.signaler).not.toHaveBeenCalled();
    expect(store.messages().map((message) => message.content)).toEqual(['Et ensuite ?']);
    expect(isTemporaryId(store.messages()[0].id)).toBe(true);
    expect(store.draft()).toBe('');
    expect(store.isStreaming()).toBe(true);
  });

  it('un autre refus (tour déjà en cours, message trop long) ne renouvelle rien', async () => {
    const { store, assistant, session } = await opened();
    assistant.sendMessage.mockRejectedValueOnce(new ApiError('WORKFLOW_BUSY', 409, 'Workflow busy'));
    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();

    assistant.sendMessage.mockRejectedValueOnce(new ApiError('VALIDATION_ERROR', 400, 'Invalid request'));
    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();

    expect(session.renewRoles).not.toHaveBeenCalled();
    expect(assistant.sendMessage).toHaveBeenCalledTimes(2);
  });
});

describe('ChatStore : la zone de réponse', () => {
  it('garde ce que la personne écrit', () => {
    const { store } = setup();
    expect(store.draft()).toBe('');
    store.writeDraft('On garde janvier libre ?');
    expect(store.draft()).toBe('On garde janvier libre ?');
  });

  it('un message refusé revient devant ce que la personne a écrit entre-temps', async () => {
    const { store, assistant, setState } = setup();
    store.initWorkflow('semi');
    await tick();
    assistant.sendMessage.mockRejectedValue(new ApiError('WORKFLOW_BUSY', 409, 'Workflow busy'));
    setState(processing('thinking'));

    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    // e-conversation a vidé la zone à l'envoi, et la personne a déjà repris.
    store.writeDraft('Autre chose :');
    await tick();

    expect(store.draft()).toBe('Bonjour\nAutre chose :');
  });

  it('un message accepté ne revient pas', async () => {
    const { store, setState } = setup();
    store.initWorkflow('semi');
    await tick();
    setState(processing('saving-message'));
    store.sendMessageToAi({ message: 'On commence ?', objectiveId: 'semi' });
    await tick();
    expect(store.draft()).toBe('');
  });

  it('giveBackToDraft : le texte rendu seul dans une zone vide, sinon devant ce qui y est écrit', () => {
    expect(giveBackToDraft('', 'Bonjour')).toBe('Bonjour');
    expect(giveBackToDraft('   ', 'Bonjour')).toBe('Bonjour');
    expect(giveBackToDraft('Suite', 'Bonjour')).toBe('Bonjour\nSuite');
  });
});

describe('ChatStore : le flux de l’assistant', () => {
  const HISTORY: ConversationResponse = {
    id: 'c1',
    messages: [
      { id: 'm1', sender: 'u1', content: 'Salut.', createdAt: new Date(2026, 9, 20, 9).toISOString() },
      { id: 'm2', sender: 'AI', content: 'Bonjour.', createdAt: new Date(2026, 9, 20, 10).toISOString() },
    ],
  };
  /** Un tour joué ailleurs : le message de la personne, puis la réponse d'Akari. */
  const ELSEWHERE = [
    { id: 'm3', sender: 'u1', content: 'Et la vitesse ?', createdAt: new Date(2026, 9, 20, 11).toISOString() },
    { id: 'm4', sender: 'AI', content: 'Ajoutons du fractionné.', createdAt: new Date(2026, 9, 20, 12).toISOString() },
  ];
  const AFTER: ConversationResponse = { id: 'c1', messages: [...HISTORY.messages, ...ELSEWHERE] };
  const replied = () => ready({ lastRegisteredMessage: ELSEWHERE[1] });
  /** Le tour en cours, le message de la personne enregistré (comme le serveur le rend dès l'envoi). */
  const thinking = () => processing('thinking', { lastRegisteredMessage: ELSEWHERE[0] });
  const contents = (store: { orderLatestMessages(): { content: string }[] }) => store.orderLatestMessages().map((message) => message.content);

  /** L'écran ouvert sur l'objectif : l'historique chargé, Akari au repos, le flux ouvert. */
  async function opened() {
    const context = setup();
    context.assistant.conversation.mockResolvedValue(HISTORY);
    context.store.loadChatHistory({ objectifId: 'semi' });
    context.store.initWorkflow('semi');
    await tick();
    context.announce({ type: 'connected', reconnected: false });
    await tick();
    return context;
  }

  const setVisibility = (visibility: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    document.dispatchEvent(new Event('visibilitychange'));
  };

  afterEach(() => {
    // Rend à jsdom son propre état de visibilité.
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it('suit le flux de l’objectif ouvert, sans rien relire à sa première ouverture', async () => {
    const { store, assistant, akariWrites, streams } = await opened();

    expect(assistant.events).toHaveBeenCalledWith('semi');
    expect(streams.opened).toEqual(['semi']);
    // L'état vient d'être lu à l'ouverture de l'écran : une fois.
    expect(assistant.state).toHaveBeenCalledTimes(1);
    expect(assistant.conversation).toHaveBeenCalledTimes(1);
    expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();
    expect(store.canSendMessage()).toBe(true);
  });

  describe('pendant un tour lancé ici', () => {
    it('la réponse annoncée est lue tout de suite, sans attendre la prochaine interrogation', async () => {
      const { store, assistant, annonces, akariWrites, setState, announce } = await opened();
      setState(thinking());
      store.sendMessageToAi({ message: 'Et la vitesse ?', objectiveId: 'semi' });
      await tick();
      expect(store.isStreaming()).toBe(true);
      const readsBefore = assistant.state.mock.calls.length;

      // Akari répond 300 ms après la dernière interrogation : la suivante n'aurait lieu que 700 ms plus tard.
      await tick(300);
      setState(replied());
      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick();

      expect(assistant.state).toHaveBeenCalledTimes(readsBefore + 1);
      expect(store.isStreaming()).toBe(false);
      expect(store.canSendMessage()).toBe(true);
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
      expect(annonces.annoncer).toHaveBeenCalledWith(AKARI_REPLIED);
      // Le tour s'est joué ici : cette page a tout vu, rien d'autre n'est relu.
      expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();
      expect(assistant.conversation).toHaveBeenCalledTimes(1);
    });

    it('l’interrogation l’avait déjà lue : l’annonce ne relit rien', async () => {
      const { store, assistant, annonces, setState, announce } = await opened();
      setState(thinking());
      store.sendMessageToAi({ message: 'Et la vitesse ?', objectiveId: 'semi' });
      await tick();
      setState(replied());
      await tick(AKARI_POLL_INTERVAL);
      expect(store.messages().at(-1)?.id).toBe('m4');
      const reads = assistant.state.mock.calls.length;
      const conversations = assistant.conversation.mock.calls.length;

      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick(3 * AKARI_POLL_INTERVAL);

      expect(assistant.state).toHaveBeenCalledTimes(reads);
      expect(assistant.conversation).toHaveBeenCalledTimes(conversations);
      expect(annonces.annoncer).toHaveBeenCalledTimes(1);
    });
  });

  describe('un tour joué ailleurs (un autre onglet, un autre appareil)', () => {
    it('au repos : la conversation et les objectifs sont relus, et la réponse est annoncée', async () => {
      const { store, assistant, annonces, akariWrites, setState, announce } = await opened();
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.']);

      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick();

      // Le message écrit ailleurs et la réponse d'Akari, dans l'ordre.
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
      expect(annonces.annoncer).toHaveBeenCalledWith(AKARI_REPLIED);
      expect(annonces.signaler).not.toHaveBeenCalled();
      expect(store.canSendMessage()).toBe(true);
      expect(store.isStreaming()).toBe(false);
    });

    it('garde ce que la personne écrit ici pendant ce temps', async () => {
      const { store, assistant, setState, announce } = await opened();
      store.writeDraft('Je réfléchis encore à');

      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick();

      expect(store.draft()).toBe('Je réfléchis encore à');
    });

    /** Un tour lancé ici, où Akari demande un accord : la page attend la réponse de la personne, sans interroger. */
    async function awaitingPermissionHere() {
      const context = await opened();
      context.setState(thinking());
      context.store.sendMessageToAi({ message: 'Et la vitesse ?', objectiveId: 'semi' });
      await tick();
      context.setState(asking(STAGE_CALL));
      await tick(AKARI_POLL_INTERVAL);
      expect(context.store.isAwaitingPermission()).toBe(true);
      expect(context.akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();
      return context;
    }

    it('un accord donné ailleurs : la demande s’en va, et ce qu’Akari a ajouté arrive', async () => {
      const { store, assistant, akariWrites, setState, announce } = await awaitingPermissionHere();

      // La personne accepte sur son téléphone : cette page n'interroge plus, seul le flux le lui apprend.
      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick();

      expect(store.isAwaitingPermission()).toBe(false);
      expect(store.canSendMessage()).toBe(true);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
      // Elle n'a pas accepté ici : AkariWritesStore n'attendait rien.
      expect(akariWrites.reloadAfterWrite).not.toHaveBeenCalled();
      expect(contents(store)).toContain('Ajoutons du fractionné.');
    });

    it('sans flux, la demande à laquelle on a déjà répondu ailleurs mène aussi à tout relire', async () => {
      const { store, assistant, annonces, akariWrites, setState } = await awaitingPermissionHere();

      assistant.respondToPermission.mockRejectedValueOnce(new ApiError('NO_PENDING_PERMISSION', 409, 'No pending permission'));
      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      store.respondToPermission(true);
      await tick();

      expect(annonces.signaler).not.toHaveBeenCalled();
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
    });

    it('un message envoyé pendant ce tour est refusé (tour déjà en cours) : la page suit alors ce tour, et relit tout à sa fin', async () => {
      const { store, assistant, annonces, akariWrites, setState } = await opened();
      assistant.sendMessage.mockRejectedValueOnce(new ApiError('WORKFLOW_BUSY', 409, 'Workflow busy'));
      setState(processing('thinking'));

      store.sendMessageToAi({ message: 'Autre chose', objectiveId: 'semi' });
      await tick();
      expect(annonces.signaler).toHaveBeenCalledWith(AKARI_REPORTS.busy);
      expect(store.draft()).toBe('Autre chose');
      expect(store.isStreaming()).toBe(true);
      expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();

      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      await tick(AKARI_POLL_INTERVAL);

      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
      // Son propre message, refusé, attend toujours dans la zone de réponse.
      expect(store.draft()).toBe('Autre chose');
    });

    it('ne relit qu’une fois : le tour suivant, lancé ici, ne recharge plus rien', async () => {
      const { store, assistant, akariWrites, setState, announce } = await opened();
      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      announce({ type: 'turn.succeeded', replyMessageId: 'm4' });
      await tick();
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);

      const mine = { id: 'm5', sender: 'u1', content: 'Merci.', createdAt: new Date(2026, 9, 20, 13).toISOString() };
      const answer = { id: 'm6', sender: 'AI', content: 'Avec plaisir.', createdAt: new Date(2026, 9, 20, 14).toISOString() };
      setState(processing('thinking', { lastRegisteredMessage: mine }));
      store.sendMessageToAi({ message: 'Merci.', objectiveId: 'semi' });
      await tick();
      setState(ready({ lastRegisteredMessage: answer }));
      await tick(AKARI_POLL_INTERVAL);

      expect(contents(store).slice(-2)).toEqual(['Merci.', 'Avec plaisir.']);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
    });
  });

  describe('après une coupure du flux', () => {
    it('l’état est relu ; sans rien de neuf, rien d’autre', async () => {
      const { assistant, akariWrites, announce } = await opened();
      announce({ type: 'connected', reconnected: true });
      await tick();

      expect(assistant.state).toHaveBeenCalledTimes(2);
      expect(assistant.conversation).toHaveBeenCalledTimes(1);
      expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();
    });

    it('un tour joué ailleurs pendant la coupure est rattrapé', async () => {
      const { store, assistant, annonces, akariWrites, setState, announce } = await opened();
      // L'annonce s'est perdue : le flux n'est pas rejoué.
      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      announce({ type: 'connected', reconnected: true });
      await tick();

      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
      expect(annonces.annoncer).toHaveBeenCalledWith(AKARI_REPLIED);
    });

    it('un tour en cours ailleurs est suivi jusqu’à sa fin, puis tout est relu', async () => {
      const { store, assistant, akariWrites, setState, announce } = await opened();
      setState(processing('thinking', { lastRegisteredMessage: ELSEWHERE[0] }));
      announce({ type: 'connected', reconnected: true });
      await tick();

      // La page montre qu'Akari travaille, et le message écrit ailleurs.
      expect(store.isStreaming()).toBe(true);
      expect(store.canSendMessage()).toBe(false);
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?']);
      expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();

      setState(replied());
      assistant.conversation.mockResolvedValue(AFTER);
      await tick(AKARI_POLL_INTERVAL);
      expect(store.isStreaming()).toBe(false);
      expect(contents(store)).toEqual(['Salut.', 'Bonjour.', 'Et la vitesse ?', 'Ajoutons du fractionné.']);
      expect(akariWrites.reloadAfterTurnElsewhere).toHaveBeenCalledTimes(1);
    });

    it('pendant un tour suivi ici, l’interrogation continue comme avant', async () => {
      const { store, akariWrites, setState, announce } = await opened();
      setState(thinking());
      store.sendMessageToAi({ message: 'Et la vitesse ?', objectiveId: 'semi' });
      await tick();
      announce({ type: 'connected', reconnected: true });
      await tick();
      expect(store.isStreaming()).toBe(true);

      setState(replied());
      await tick(AKARI_POLL_INTERVAL);
      expect(store.isStreaming()).toBe(false);
      expect(store.messages().at(-1)?.id).toBe('m4');
      expect(akariWrites.reloadAfterTurnElsewhere).not.toHaveBeenCalled();
    });
  });

  describe('l’onglet', () => {
    it('caché, ferme le flux ; de retour, le rouvre et relit l’état', async () => {
      const { assistant, streams, announce } = await opened();
      expect(streams).toEqual({ opened: ['semi'], closed: [] });

      setVisibility('hidden');
      await tick();
      expect(streams).toEqual({ opened: ['semi'], closed: ['semi'] });

      setVisibility('visible');
      await tick();
      expect(streams).toEqual({ opened: ['semi', 'semi'], closed: ['semi'] });

      // Pour ApiEventStream c'est un nouvel abonnement, donc une première ouverture ; pour l'écran, un retour.
      announce({ type: 'connected', reconnected: false });
      await tick();
      expect(assistant.state).toHaveBeenCalledTimes(2);
    });

    it('caché dès l’ouverture de l’écran, n’ouvre le flux qu’une fois visible', async () => {
      setVisibility('hidden');
      const { store, streams } = setup();
      store.initWorkflow('semi');
      await tick();
      expect(streams.opened).toEqual([]);

      setVisibility('visible');
      await tick();
      expect(streams.opened).toEqual(['semi']);
    });

    it('un événement de visibilité qui ne change rien ne rouvre pas le flux', async () => {
      const { streams } = await opened();
      setVisibility('visible');
      await tick();
      expect(streams).toEqual({ opened: ['semi'], closed: [] });
    });
  });

  it('un autre objectif : le flux du précédent est fermé, celui du nouveau ouvert', async () => {
    const { store, assistant, streams, announce } = await opened();
    store.initWorkflow('marathon');
    await tick();
    expect(streams).toEqual({ opened: ['semi', 'marathon'], closed: ['semi'] });

    // La première ouverture du flux du nouvel objectif ne relit rien de plus.
    const reads = assistant.state.mock.calls.length;
    announce({ type: 'connected', reconnected: false });
    await tick();
    expect(assistant.state).toHaveBeenCalledTimes(reads);
  });

  it('quitter l’écran ferme le flux', async () => {
    const { streams } = await opened();
    TestBed.resetTestingModule();
    expect(streams).toEqual({ opened: ['semi'], closed: ['semi'] });
  });

  it('un flux en panne ne casse rien et ne se signale pas : la conversation marche comme avant', async () => {
    const { store, assistant, annonces, setState } = setup();
    assistant.events.mockReturnValue(throwError(() => new Error('flux cassé')));
    store.initWorkflow('semi');
    await tick();
    expect(annonces.signaler).not.toHaveBeenCalled();
    expect(store.canSendMessage()).toBe(true);

    setState(processing('thinking', { lastRegisteredMessage: registered('m8', 'u1', 'Bonjour') }));
    store.sendMessageToAi({ message: 'Bonjour', objectiveId: 'semi' });
    await tick();
    setState(ready({ lastRegisteredMessage: registered('m9', 'AI', 'Bonjour.') }));
    await tick(AKARI_POLL_INTERVAL);
    expect(store.messages().map((message) => message.id)).toEqual(['m8', 'm9']);
    expect(annonces.signaler).not.toHaveBeenCalled();
  });
});

describe('ChatStore : ce que fait Akari', () => {
  it('suit le journal du tour, et l’efface à la fin du tour', async () => {
    const { store, setState } = setup();
    setState(ready({ status: 'processing', activity: activity('reviewing', { round: 2, done: ['saving-message', 'reading'] }) }));
    store.initWorkflow('semi');
    await tick();

    expect(store.processingStatus()).toBe('Akari fait le point, 2e tour…');
    expect(store.journal()).toEqual(["J'ai noté ton message.", "J'ai regardé ton objectif."]);

    setState(ready({ lastRegisteredMessage: registered('m2', 'AI', 'Voici 4 étapes.') }));
    await tick(AKARI_POLL_INTERVAL);

    expect(store.activity()).toBeNull();
    expect(store.journal()).toEqual([]);
  });

  it('efface le journal quand l’API refuse de rendre l’état : plus rien ne semble en cours', async () => {
    const { store, assistant, setState } = setup();
    setState(ready({ status: 'processing', activity: activity('reviewing', { round: 2, done: ['saving-message'] }) }));
    store.initWorkflow('semi');
    await tick();
    expect(store.journal()).toEqual(["J'ai noté ton message."]);

    assistant.state.mockRejectedValue(new ApiError('CONVERSATION_NOT_FOUND', 404, 'No conversation found for reference semi'));
    await tick(AKARI_POLL_INTERVAL);

    expect(store.isStreaming()).toBe(false);
    expect(store.journal()).toEqual([]);
  });

  it('dit que la réponse à une demande d’accord est partie, le temps que le serveur la rende', async () => {
    const { store, setState } = setup();
    setState(asking(STAGE_CALL));
    store.initWorkflow('semi');
    await tick();

    setState(processing('writing'));
    store.respondToPermission(true);

    expect(store.isStreaming()).toBe(true);
    expect(store.processingStatus()).toBe('Akari reçoit ta réponse…');
  });
});

describe('la voix d’Akari', () => {
  it.each(Object.values(AKARI_REPORTS))('« %s » parle comme Empreinte et dit quoi faire', (report) => {
    expect(voiceIssues(report)).toEqual([]);
    expect(report).toMatch(/réessaie|recharge la page/i);
  });
});

describe('sendFailureReport et akariFailureReport', () => {
  it('dit pourquoi un message ne part pas, d’après le code de l’API', () => {
    expect(sendFailureReport('WORKFLOW_BUSY')).toBe(AKARI_REPORTS.busy);
    expect(sendFailureReport('VALIDATION_ERROR')).toBe(AKARI_REPORTS.messageTooLong);
    expect(sendFailureReport('PAYLOAD_TOO_LARGE')).toBe(AKARI_REPORTS.messageTooLong);
    expect(sendFailureReport('TOO_MANY_REQUESTS')).toBe(AKARI_REPORTS.tooManyMessages);
    expect(sendFailureReport('UNAUTHENTICATED')).toBe(FAILURE_REPORTS.sessionEnded);
    expect(sendFailureReport('NETWORK_ERROR')).toBe(AKARI_REPORTS.startConversation);
    expect(sendFailureReport()).toBe(AKARI_REPORTS.startConversation);
  });

  it('un refus du compte n’est pas une panne : jamais « vérifie ta connexion »', () => {
    expect(isAccountRefusal('AKARI_QUOTA_EXCEEDED')).toBe(true);
    expect(isAccountRefusal('FORBIDDEN')).toBe(true);
    expect(isAccountRefusal('WORKFLOW_BUSY')).toBe(false);
    expect(isAccountRefusal()).toBe(false);
    expect(sendFailureReport('AKARI_QUOTA_EXCEEDED')).toBe(AKARI_CLOSED);
    expect(sendFailureReport('FORBIDDEN')).toBe(AKARI_CLOSED);
    expect(AKARI_CLOSED).not.toMatch(/connexion/i);
  });

  it('une lecture refusée : la session terminée ou trop de requêtes, sinon la phrase de la lecture', () => {
    expect(akariFailureReport(AKARI_REPORTS.loadConversation, 'INVALID_SESSION')).toBe(FAILURE_REPORTS.sessionEnded);
    expect(akariFailureReport(AKARI_REPORTS.loadConversation, 'TOO_MANY_REQUESTS')).toBe(AKARI_REPORTS.tooManyMessages);
    expect(akariFailureReport(AKARI_REPORTS.loadConversation, 'CONVERSATION_NOT_FOUND')).toBe(AKARI_REPORTS.loadConversation);
  });
});
