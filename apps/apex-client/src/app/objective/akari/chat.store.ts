import { patchState, signalStore, withComputed, withHooks, withMethods, withState } from "@ngrx/signals";
import { MessageViewModel } from "./chat.models";
import { SessionStore } from "../../../chore/stores/session.store";
import { DOCUMENT, computed, inject } from "@angular/core";
import { rxMethod } from "@ngrx/signals/rxjs-interop";
import {
  EMPTY,
  catchError,
  concatMap,
  defer,
  distinctUntilChanged,
  exhaustMap,
  from,
  fromEvent,
  map,
  pipe,
  startWith,
  switchMap,
  takeWhile,
  tap,
  throwError,
  timer,
} from "rxjs";
import { tapResponse } from "@ngrx/operators";
import { akariJournal, akariStatusLine } from "./activity.mapper";
import { CREATE_STAGE_TOOL, CREATE_TASK_TOOL, MessageMapper } from "./message.mapper";
import { AKARI_CLOSED, akariQuotaPhrase, akariQuotaReset } from "./quota.mapper";
import { whenSignedIn } from "../../../chore/stores/utils/filter-auth-operation";
import { isTemporaryId, withOptimistiqueId } from "../../../chore/stores/utils/map-optimistique-id";
import { AnnoncesStore } from "../../../chore/stores/annonces.store";
import { AkariWritesStore } from "../../../chore/stores/akari-writes.store";
import { AssistantApi } from "../../../chore/api/assistant.api";
import { ApiError, akariQuotaOf, errorCodeOf, isUnknownOutcome, retryWhileTransient } from "../../../chore/api/api-error";
import { FAILURE_REPORTS } from "../../../chore/constants/messages.constante";
import type {
  AssistantEvent,
  RegisteredMessage,
  ToolCall,
  WorkflowActivity,
  WorkflowState,
  WorkflowStatus,
} from "../../../chore/api/api.models";

export type ChatState = {
  messages: MessageViewModel[];
  isStreaming: boolean;
  isLoading: boolean;
  /** L'historique a été chargé (ou n'a pas pu l'être) : une conversation vide est alors vraiment vide. */
  historyLoaded: boolean;
  /** L'objectif dont le workflow d'Akari est suivi (l'API identifie un workflow par son objectif). */
  objectiveId?: string;
  /** Où en est le workflow, d'après l'API ; null tant que son état n'est pas connu. */
  workflowStatus: WorkflowStatus | null;
  /** Ce que fait Akari pendant un tour, pour la ligne d'état et son journal ; null au repos. */
  activity: WorkflowActivity | null;
  pendingToolCall: ToolCall | null;
  /** Ce que la personne écrit dans la zone de réponse : un message refusé, ou qui n'est pas parvenu, y revient. */
  draft: string;
  /**
   * Le compte ne permet pas, ou plus, d'écrire à Akari (quota atteint, aucun accès) : sa phrase, dite dans le fil
   * jusqu'au prochain message accepté, ou jusqu'au moment où le quota se relève.
   */
  quotaRefusal: string | null;
}

const initialState: ChatState = {
  messages: [],
  isStreaming: false,
  isLoading: false,
  historyLoaded: false,
  objectiveId: undefined,
  workflowStatus: null,
  activity: null,
  pendingToolCall: null,
  draft: "",
  quotaRefusal: null
};


const WRITE_TOOLS = new Set<string>([CREATE_STAGE_TOOL, CREATE_TASK_TOOL]);

/**
 * L'intervalle d'interrogation de l'état du workflow pendant un tour. Le flux de l'assistant annonce la réponse
 * d'Akari, pas l'état : ce que fait Akari, une demande d'accord et une panne ne se lisent qu'en l'interrogeant.
 */
export const AKARI_POLL_INTERVAL = 1000;

/**
 * Les lectures en panne passagère avant de le dire. L'état du workflow (et la conversation relue à la fin
 * d'un tour) est relu sans limite, de plus en plus espacé : la note vient avec le quatrième nouvel essai
 * (vers 7 s) et reste jusqu'à ce que le serveur réponde. La conversation ouverte avec l'écran n'est relue
 * que quatre fois (1 s, 2 s, 4 s, 8 s) avant de le dire.
 */
export const AKARI_RETRIES_BEFORE_REPORT = 4;

/**
 * Le plus long délai qu'un minuteur du navigateur sait attendre (2^31 - 1 ms, près de 25 jours) : au-delà, il
 * partirait tout de suite.
 */
export const LONGEST_TIMER_DELAY = 2_147_483_647;

/** Annoncé aux lecteurs d'écran quand une réponse d'Akari arrive. */
export const AKARI_REPLIED = "Akari a répondu.";

/** Ce qui n'a pas marché dans la conversation, et quoi faire (signalé par la coque). */
export const AKARI_REPORTS = {
  loadConversation: "Je n'ai pas pu retrouver notre conversation. Vérifie ta connexion, puis recharge la page.",
  startConversation: "Je n'arrive pas à te répondre pour l'instant. Vérifie ta connexion, puis recharge la page.",
  /** Le serveur ne répond plus pendant un tour : l'écran continue de l'interroger, la note part dès qu'il répond. */
  unreachable: "Je n'arrive pas à te répondre pour l'instant. Vérifie ta connexion, je réessaie en attendant.",
  /** Un envoi resté sans réponse, que la conversation relue ne contient pas : le serveur ne l'a pas reçu. */
  notSent: "Ton message ne m'est pas parvenu. Réessaie de me l'envoyer.",
  /** Le tour s'est arrêté sur le serveur (IA indisponible…) : le message de la personne est enregistré. */
  turnInterrupted: "Je n'ai pas pu terminer ma réponse. Réessaie dans un instant.",
  /** Un tour est déjà en cours (dans un autre onglet…). */
  busy: "Je réponds encore à ton message précédent. Attends ma réponse, puis réessaie.",
  messageTooLong: "Ton message est trop long. Raccourcis-le, puis réessaie.",
  tooManyMessages: "Beaucoup de messages à la suite. Attends une minute, puis réessaie.",
} as const;

/**
 * La phrase à signaler quand la conversation ou le workflow ne répond pas comme prévu, d'après le code
 * d'erreur de l'API ; `fallback` sans code connu (réseau, panne du serveur…).
 */
export function akariFailureReport(fallback: string, errorCode?: string): string {
  switch (errorCode) {
    case "TOO_MANY_REQUESTS":
      return AKARI_REPORTS.tooManyMessages;
    case "UNAUTHENTICATED":
    case "INVALID_SESSION":
      return FAILURE_REPORTS.sessionEnded;
    default:
      return fallback;
  }
}

/** Le compte ne permet pas, ou plus, d'écrire à Akari : son quota est atteint, ou aucune règle ne le lui ouvre. */
export function isAccountRefusal(errorCode?: string): boolean {
  return errorCode === "AKARI_QUOTA_EXCEEDED" || errorCode === "FORBIDDEN";
}

/**
 * La phrase à signaler quand un message ne part pas, d'après le code d'erreur de l'API. Un refus du compte
 * (isAccountRefusal) n'est pas une panne : ChatStore le dit dans le fil, avec sa limite (akariQuotaPhrase) ;
 * ici, sans le détail du refus, il reste une phrase qui ne parle pas de connexion.
 */
export function sendFailureReport(errorCode?: string): string {
  switch (errorCode) {
    case "WORKFLOW_BUSY":
      return AKARI_REPORTS.busy;
    case "VALIDATION_ERROR":
    case "PAYLOAD_TOO_LARGE":
      return AKARI_REPORTS.messageTooLong;
    case "AKARI_QUOTA_EXCEEDED":
    case "FORBIDDEN":
      return AKARI_CLOSED;
    default:
      return akariFailureReport(AKARI_REPORTS.startConversation, errorCode);
  }
}

/**
 * Un texte qui revient dans la zone de réponse (un message refusé, ou qui n'est pas parvenu), devant ce que la
 * personne a écrit depuis : rien de ce qu'elle a écrit ne se perd.
 */
export function giveBackToDraft(draft: string, returned: string): string {
  return draft.trim() ? `${returned}\n${draft}` : returned;
}

/**
 * La phrase à signaler quand la réponse à une demande d'accord n'aboutit pas ; null quand l'interrogation
 * qui suit suffit : la demande avait déjà sa réponse (NO_PENDING_PERMISSION, un autre onglet), ou le
 * serveur n'a pas répondu (sa note vient avec l'interrogation, et la demande revient à l'écran si la
 * réponse n'est pas arrivée).
 */
export function answerFailureReport(error: unknown): string | null {
  const code = errorCodeOf(error);
  if (code === "NO_PENDING_PERMISSION" || (error instanceof ApiError && error.status === 0)) return null;
  if (isUnknownOutcome(error)) return AKARI_REPORTS.turnInterrupted;
  return akariFailureReport(AKARI_REPORTS.startConversation, code);
}

/**
 * La conversation avec Akari sur un objectif. Le workflow d'Akari tourne sur le serveur (Apex Brain) :
 * l'écran envoie un message ou sa réponse à une demande d'accord, puis interroge l'état chaque seconde
 * jusqu'au repos (prêt, ou en attente d'un accord).
 *
 * Tant que l'écran est ouvert et l'onglet visible, il suit aussi le flux de l'assistant (AssistantApi.events) :
 * la réponse d'Akari est lue dès qu'elle est annoncée, et un tour joué ailleurs (un autre onglet, un autre
 * appareil) arrive ici, avec ce qu'Akari y a ajouté. Le flux est un confort : sans lui, tout marche comme avant.
 */
export const ChatStore = signalStore(
  withState<ChatState>(initialState),
  withComputed((store) => ({
    orderLatestMessages: computed(() => [...store.messages()].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())),
    // On ne peut écrire que lorsque le workflow est au repos et attend un nouveau message ;
    // tout autre état veut dire qu'un tour est encore en cours sur cette conversation.
    canSendMessage: computed(() => store.workflowStatus() === "ready"),
    // Ce que fait Akari pendant un tour (voir `isStreaming`).
    processingStatus: computed(() => akariStatusLine(store.activity())),
    // Ce qu'il a déjà fait pendant ce tour.
    journal: computed(() => akariJournal(store.activity())),
    // Le workflow attend que la personne accepte ou refuse un outil.
    isAwaitingPermission: computed(() => store.pendingToolCall() !== null),
    // Ce qu'Akari demande d'ajouter, pour la phrase de l'écran.
    permissionRequest: computed(() => MessageMapper.toPermissionRequest(store.pendingToolCall())),
  })),
  withMethods((store,
    assistant = inject(AssistantApi),
    sessionStore = inject(SessionStore),
    // Fourni par la coque (comme ObjectiveStore) : le rechargement après une écriture acceptée survit au
    // départ de l'écran Akari, que ChatStore quitte avec lui.
    akariWrites = inject(AkariWritesStore),
    annonces = inject(AnnoncesStore),
    document = inject(DOCUMENT)
  )=> {
    // La panne de tour déjà connue (lastError.at) : l'état la rend jusqu'au message suivant, seule une
    // panne nouvelle est signalée.
    let knownErrorAt: string | null = null;

    // Un tour, ou un bout de tour, s'est joué ailleurs (un autre onglet, un autre appareil) : cette page n'a
    // pas vu le message de la personne, ni ce qu'Akari a ajouté avec son accord. À la fin du tour, la
    // conversation et les objectifs sont relus.
    let playedElsewhere = false;

    // L'objectif dont le flux a déjà été ouvert : une nouvelle ouverture suit une coupure.
    let streamOpenedFor: string | null = null;

    // La conversation, avec quelques nouveaux essais en cas de panne passagère (réseau, serveur qui se réveille).
    const readConversation = (objectiveId: string) =>
      defer(() => assistant.conversation(objectiveId)).pipe(retryWhileTransient({ maxRetries: AKARI_RETRIES_BEFORE_REPORT }));

    // Une lecture relancée tant que la panne est passagère : au bout de quelques essais, la personne apprend
    // que le serveur ne répond pas ; la note s'en va dès qu'il répond de nouveau.
    const untilAnswered = <T>(read: () => Promise<T>) =>
      defer(read).pipe(
        retryWhileTransient<T>({
          onRetry: (retryCount) => {
            if (retryCount === AKARI_RETRIES_BEFORE_REPORT) annonces.signaler(AKARI_REPORTS.unreachable);
          },
        }),
        tap(() => annonces.retirer(AKARI_REPORTS.unreachable))
      );

    const readState = (objectiveId: string) => untilAnswered(() => assistant.state(objectiveId));

    // Affiche un message que le workflow vient d'enregistrer (de la personne ou d'Akari) sans
    // recharger toute la conversation. Le message de la personne était déjà affiché à l'envoi
    // (optimiste) : on remplace son id temporaire par le vrai ; celui d'Akari est ajouté à la suite.
    // Dédoublonné par id : les états répétés de l'interrogation n'ajoutent jamais deux fois le même.
    // Rend le message ajouté, ou null s'il était déjà là.
    const upsertRegisteredMessage = (registered: RegisteredMessage): MessageViewModel | null => {
      const messages = store.messages();

      if (messages.some((message) => message.id === registered.id)) {
        return null;
      }

      const view: MessageViewModel = {
        id: registered.id,
        content: registered.content,
        sender: MessageMapper.senderOf(registered.sender),
        timestamp: new Date(registered.createdAt),
      };

      if (view.sender === "user") {
        // Le dernier envoyé d'abord : un message plus ancien au même texte peut attendre encore sa relecture.
        let optimisticIndex = -1;
        for (let index = messages.length - 1; index >= 0 && optimisticIndex === -1; index--) {
          const message = messages[index];
          if (message.sender === "user" && isTemporaryId(message.id) && message.content === view.content) optimisticIndex = index;
        }

        if (optimisticIndex !== -1) {
          const reconciled = [...messages];
          reconciled[optimisticIndex] = view;
          patchState(store, { messages: reconciled });
          return view;
        }
      }

      patchState(store, { messages: [...messages, view] });
      return view;
    };

    // Relit la conversation à la fin d'un tour quand un message de la personne garde son id temporaire :
    // l'interrogation ne l'a pas vu enregistré, ou son envoi est resté sans réponse. Chaque message en
    // attente retrouve sa copie enregistrée (même texte, pas encore affichée) et prend sa place. Un message
    // qui attendait déjà avant la relecture et n'a pas de copie n'est pas arrivé : il quitte la conversation,
    // et la personne en est prévenue. La relecture continue tant que la panne est passagère.
    const refreshHistory = rxMethod<string>(
      pipe(
        switchMap((objectiveId) => {
          const pending = new Set(store.messages().filter((message) => isTemporaryId(message.id)).map((message) => message.id));
          return untilAnswered(() => assistant.conversation(objectiveId)).pipe(
            tapResponse({
              next: (conversation) => {
                const messages = store.messages();
                const refreshed = MessageMapper.fromConversationToMessages(conversation);
                const shown = new Set(messages.filter((message) => !isTemporaryId(message.id)).map((message) => message.id));
                const copies = refreshed
                  .filter((message) => message.sender === "user" && !shown.has(message.id))
                  .map((message) => message.content);
                // Dans l'ordre de l'envoi : les messages qui attendaient avant la relecture d'abord.
                const unmatched = messages.filter((message) => {
                  if (!isTemporaryId(message.id)) return false;
                  const copy = copies.indexOf(message.content);
                  if (copy !== -1) copies.splice(copy, 1);
                  return copy === -1;
                });

                // Ceux qui ne sont pas arrivés quittent le fil et reviennent dans la zone de réponse.
                const lost = unmatched.filter((message) => pending.has(message.id));
                patchState(store, { messages: [...refreshed, ...unmatched.filter((message) => !pending.has(message.id))] });
                if (lost.length > 0) {
                  patchState(store, { draft: giveBackToDraft(store.draft(), lost.map((message) => message.content).join("\n")) });
                  annonces.signaler(AKARI_REPORTS.notSent);
                }
              },
              error: (error) => {
                console.error(error);
                // Les messages en attente le restent : une page rechargée dira s'ils sont arrivés.
                if (pending.size > 0) annonces.signaler(akariFailureReport(AKARI_REPORTS.loadConversation, errorCodeOf(error)));
              },
            })
          );
        })
      )
    );

    // Un état du workflow rendu par l'API : la ligne d'état, la demande d'accord, le dernier message.
    const applyState = (state: WorkflowState) => {
      // Un tour était en cours avant cet état : un message d'Akari qui arrive est une nouvelle réponse
      // (et non le dernier message d'une conversation reprise).
      const previous = store.workflowStatus();
      const wasRunning = previous === "processing" || previous === "awaiting-permission";
      const awaitingPermission = state.status === "awaiting-permission";
      // Une panne nouvelle, et non celle d'un tour plus ancien que l'état rend encore.
      const errorAt = state.lastError?.at ?? null;
      const newError = errorAt !== null && errorAt !== knownErrorAt;
      knownErrorAt = errorAt;

      patchState(store, {
        objectiveId: state.objectiveId,
        workflowStatus: state.status,
        activity: state.activity ?? null,
        // Pendant l'attente d'un accord, Akari ne « réfléchit » plus : l'écran montre sa
        // demande, avec « Ajouter » et « Pas maintenant ».
        isStreaming: state.status === "processing",
        pendingToolCall: awaitingPermission ? state.pendingToolCall : null,
      });

      const added = state.lastRegisteredMessage ? upsertRegisteredMessage(state.lastRegisteredMessage) : null;
      // Une réponse d'Akari arrivée pendant un tour, ou alors que cette page le croyait au repos (un tour joué
      // ailleurs) ; pas le dernier message d'une conversation qu'on ouvre.
      if (added?.sender === "assistant" && (wasRunning || previous === "ready")) {
        annonces.annoncer(AKARI_REPLIED);
      }

      // Cette page croyait Akari au repos, et un tour est en cours ou un message est arrivé : il s'est joué
      // ailleurs. (Un tour trouvé en cours à l'ouverture de l'écran n'en est pas un : la conversation et les
      // objectifs viennent d'être lus, et la suite se joue ici.)
      if (previous === "ready" && (state.status !== "ready" || added !== null)) playedElsewhere = true;

      if (state.status === "ready") {
        // Le tour s'est arrêté sur une panne (IA indisponible…) : la personne peut réessayer.
        if (wasRunning && newError) annonces.signaler(AKARI_REPORTS.turnInterrupted);
        if (playedElsewhere) {
          playedElsewhere = false;
          refreshHistory(state.objectiveId);
          akariWrites.reloadAfterTurnElsewhere();
        } else if (wasRunning && store.messages().some((message) => isTemporaryId(message.id))) {
          refreshHistory(state.objectiveId);
        }
      }
    };

    // Interroge l'état du workflow chaque seconde (une requête à la fois), jusqu'au repos : prêt pour un
    // message, ou en attente d'un accord. Une panne passagère ne l'arrête pas (readState).
    const watchWorkflowState = rxMethod<string>(
      pipe(
        switchMap((objectiveId) =>
          timer(0, AKARI_POLL_INTERVAL).pipe(
            exhaustMap(() => readState(objectiveId)),
            takeWhile((state) => state.status === "processing", true),
            tap((state) => applyState(state)),
            catchError((error) => {
              // L'API refuse de rendre l'état (objectif introuvable, session terminée…) : rien ne marchera
              // sur cette page avant de la recharger.
              console.error(error);
              annonces.signaler(akariFailureReport(AKARI_REPORTS.startConversation, errorCodeOf(error)));
              patchState(store, { isStreaming: false, activity: null });
              return EMPTY;
            })
          )
        )
      )
    );

    // Ce que l'API annonce en direct pour l'objectif ouvert.
    const onAssistantEvent = (objectiveId: string, event: AssistantEvent) => {
      if (store.objectiveId?.() !== objectiveId) return;

      if (event.type === "connected") {
        // À la première ouverture, l'état vient d'être lu (initWorkflow). Après une coupure, ou au retour sur
        // l'onglet, ce que l'API a annoncé entre-temps est perdu : l'état est relu.
        const reopened = streamOpenedFor === objectiveId;
        streamOpenedFor = objectiveId;
        if (reopened) watchWorkflowState(objectiveId);
        return;
      }

      // Akari a répondu. Déjà affichée : l'interrogation l'a lue avant que l'annonce n'arrive.
      if (store.messages().some((message) => message.id === event.replyMessageId)) return;
      // Cette page ne suivait pas ce tour jusqu'au bout : elle croyait Akari au repos (le tour s'est joué
      // ailleurs), ou attendait un accord (donné ailleurs).
      if (store.workflowStatus() !== "processing") playedElsewhere = true;
      // L'état est déjà à jour : il est lu tout de suite, sans attendre la prochaine interrogation.
      watchWorkflowState(objectiveId);
    };

    // L'onglet est à l'écran (true), ou caché (false).
    const tabVisible = () =>
      fromEvent(document, "visibilitychange").pipe(
        startWith(null),
        map(() => document.visibilityState !== "hidden"),
        distinctUntilChanged()
      );

    // Suit le flux de l'assistant pour l'objectif ouvert, tant que l'onglet est visible : un onglet caché ferme
    // sa connexion, et la rouvre au retour (l'état est alors relu). Le flux se termine seul si l'objectif n'a pas
    // de conversation ou si la session prend fin ; ses pannes ne sont jamais signalées.
    const followEvents = rxMethod<string>(
      pipe(
        switchMap((objectiveId) =>
          tabVisible().pipe(
            switchMap((visible) => (visible ? assistant.events(objectiveId) : EMPTY)),
            tap((event) => onAssistantEvent(objectiveId, event)),
            catchError((error) => {
              console.error(error);
              return EMPTY;
            })
          )
        )
      )
    );

    // L'envoi d'un message. Un refus du compte (quota, aucun accès) peut dater d'avant un changement de rôle : le
    // jeton d'accès garde les rôles de sa création (une heure au plus). La session est alors renouvelée une fois ;
    // si les rôles du compte ont changé (un passage premium), le message repart une fois, et c'est cette réponse
    // qui compte. Jamais plus : un second refus est dit tel quel.
    const sendWithCurrentRoles = (objectiveId: string, message: string) =>
      defer(() => assistant.sendMessage(objectiveId, message)).pipe(
        catchError((refusal) =>
          isAccountRefusal(errorCodeOf(refusal))
            ? from(sessionStore.renewRoles()).pipe(
                switchMap((changed) => (changed ? defer(() => assistant.sendMessage(objectiveId, message)) : throwError(() => refusal)))
              )
            : throwError(() => refusal)
        )
      );

    // Le quota se relève à cet instant : la réplique qui disait d'attendre s'en va (null : plus rien à attendre).
    // Le serveur reste seul juge : l'horloge de l'appareil ne fait que retirer une phrase.
    const forgetQuotaRefusalAt = rxMethod<Date | null>(
      pipe(
        switchMap((resetsAt) => {
          const delay = resetsAt ? resetsAt.getTime() - Date.now() : 0;
          return delay > 0 && delay <= LONGEST_TIMER_DELAY
            ? timer(delay).pipe(tap(() => patchState(store, { quotaRefusal: null })))
            : EMPTY;
        })
      )
    );

    // La réponse à une demande d'accord, puis l'interrogation jusqu'au repos.
    const followAnswer = rxMethod<{ objectiveId: string; answered: Promise<WorkflowState> }>(
      pipe(
        concatMap(({ objectiveId, answered }) =>
          from(answered).pipe(
            tap((state) => {
              applyState(state);
              watchWorkflowState(objectiveId);
            }),
            catchError((error) => {
              console.error(error);
              // La demande avait déjà sa réponse : elle a été donnée ailleurs, cette page n'a pas vu la suite.
              if (errorCodeOf(error) === "NO_PENDING_PERMISSION") playedElsewhere = true;
              // L'état est relu : une demande qui n'a pas reçu la réponse revient à l'écran.
              const report = answerFailureReport(error);
              if (report) annonces.signaler(report);
              watchWorkflowState(objectiveId);
              return EMPTY;
            })
          )
        )
      )
    );

    return {
    /**
     * Ouvre le workflow de l'objectif : son état dit aussitôt où il en est. Un tour interrompu (rechargement,
     * redémarrage du serveur) reprend sur le serveur sans attendre un nouveau message, et l'écran le suit.
     */
    initWorkflow: (objectiveId: string) => {
      patchState(store, { objectiveId, workflowStatus: null, activity: null, pendingToolCall: null, draft: "", quotaRefusal: null });
      playedElsewhere = false;
      streamOpenedFor = null;
      forgetQuotaRefusalAt(null);
      watchWorkflowState(objectiveId);
      followEvents(objectiveId);
    },
    /** Ce que la personne écrit dans la zone de réponse (e-conversation la vide après un envoi). */
    writeDraft: (draft: string) => {
      patchState(store, { draft });
    },
    loadChatHistory: rxMethod<{objectifId: string}>(
      pipe(
        whenSignedIn(sessionStore.isAuthenticated),
        tap(()=> patchState(store, { isLoading: true, historyLoaded: false })),
        switchMap(({objectifId}) =>
          readConversation(objectifId).pipe(
            tapResponse({
              next: (conversation) => patchState(store, { messages: MessageMapper.fromConversationToMessages(conversation), isLoading: false, historyLoaded: true }),
              error: (error)=>{
                console.error(error);
                annonces.signaler(akariFailureReport(AKARI_REPORTS.loadConversation, errorCodeOf(error)));
                patchState(store, { isLoading: false, historyLoaded: true });
              }
            })
          )
        )
      )
    ),
    clearMessages: ()=>{
      patchState(store, { messages: [] });
    },
    watchWorkflowState,
    sendMessageToAi: rxMethod<{message: string, objectiveId: string}>(
      pipe(
        whenSignedIn(sessionStore.isAuthenticated),
        withOptimistiqueId(),
        tap(({tempId, message, objectiveId})=> patchState(store, {
          objectiveId,
          // Un tour commence : plus d'envoi possible avant la réponse d'Akari.
          workflowStatus: "processing",
          activity: { step: "saving-message", elapsedMs: 0, round: 0, done: [] },
          isStreaming: true,
          messages: [...store.messages(), {
            id: tempId, // id temporaire, jusqu'à ce que le workflow enregistre le message
            content: message,
            sender: "user",
            timestamp: new Date()
          }]
        })),
        concatMap(({tempId, message, objectiveId}) =>
          sendWithCurrentRoles(objectiveId, message).pipe(
            tap((state) => {
              // Accepté : le compte permet d'écrire à Akari, la réplique qui disait le contraire s'en va.
              patchState(store, { quotaRefusal: null });
              forgetQuotaRefusalAt(null);
              applyState(state);
              watchWorkflowState(objectiveId);
            }),
            catchError((error) => {
              // Le refus d'un compte (quota atteint, Akari fermé à ce compte) n'est pas une panne : rien dans la console.
              if (!isAccountRefusal(errorCodeOf(error))) console.error(error);
              if (isUnknownOutcome(error)) {
                // Le serveur a pu recevoir le message avant que la réponse se perde : il reste affiché (en
                // attente) et l'état du workflow est relu. À la fin du tour, la conversation relue dit s'il a
                // été enregistré ; sinon, il la quitte et la personne en est prévenue (refreshHistory).
                watchWorkflowState(objectiveId);
                return EMPTY;
              }
              // Refusé : le message n'a pas été pris en compte.
              const code = errorCodeOf(error);
              // Un tour est déjà en cours, lancé ailleurs : cette page n'en a rien vu.
              if (code === "WORKFLOW_BUSY") playedElsewhere = true;
              if (isAccountRefusal(code)) {
                // Ni panne ni souci de connexion : Akari le dit lui-même dans le fil, avec la limite que le
                // serveur a rendue. Le fil n'est pas lu à voix haute : la phrase est aussi annoncée.
                const quota = akariQuotaOf(error);
                const phrase = akariQuotaPhrase(quota);
                patchState(store, { quotaRefusal: phrase });
                annonces.annoncer(phrase);
                forgetQuotaRefusalAt(akariQuotaReset(quota));
              } else {
                annonces.signaler(sendFailureReport(code));
              }
              patchState(store, {
                isStreaming: false,
                // L'état réel du workflow (un tour déjà en cours ailleurs…) est relu, sans compter le repos
                // qui arrive comme la fin d'un tour de cette page.
                workflowStatus: null,
                messages: store.messages().filter((message) => message.id !== tempId),
                // Le message quitte le fil et revient dans la zone de réponse : la personne n'a pas à le réécrire.
                draft: giveBackToDraft(store.draft(), message),
              });
              watchWorkflowState(objectiveId);
              return EMPTY;
            })
          )
        )
      )
    ),
    // Transmet la décision de la personne à l'outil en attente. Si une écriture est acceptée
    // (une étape, un pas), AkariWritesStore recharge les objectifs dès qu'elle est faite : l'arête
    // se remplit au fil des ajouts, même si la personne quitte l'écran avant la fin du tour.
    respondToPermission: (permission: boolean) => {
      const objectiveId = store.objectiveId?.();
      const call = store.pendingToolCall();
      if (!objectiveId || !call) {
        return;
      }

      patchState(store, { pendingToolCall: null, workflowStatus: "processing", isStreaming: true });
      const answered = assistant.respondToPermission(objectiveId, permission, call.id);
      if (permission && WRITE_TOOLS.has(call.name)) {
        akariWrites.reloadAfterWrite({ objectiveId, answered });
      }
      followAnswer({ objectiveId, answered });
    }
    };
  }),
  withHooks(() => {
    const annonces = inject(AnnoncesStore);
    return {
      // Hors de l'écran Akari, plus rien n'interroge le serveur : la note qui disait « je réessaie » s'en va.
      onDestroy: () => annonces.retirer(AKARI_REPORTS.unreachable),
    };
  })
)
