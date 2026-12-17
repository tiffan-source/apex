import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { type Observable, filter, map } from 'rxjs';
import { API_URL } from './api.config';
import { request } from './api-error';
import type { AssistantEvent, ConversationResponse, WorkflowState } from './api.models';
import { ApiEventStream, type StreamNotice } from './event-stream';

/** Ce qu'un avis du flux de l'assistant annonce ; null pour un événement que ce client ne connaît pas (encore). */
export function toAssistantEvent(notice: StreamNotice): AssistantEvent | null {
  if (notice.kind === 'open') return { type: 'connected', reconnected: notice.reopened };
  if (notice.event.event !== 'turn.succeeded') return null;
  try {
    const data: unknown = JSON.parse(notice.event.data);
    const replyMessageId = (data as { replyMessageId?: unknown } | null)?.replyMessageId;
    return typeof replyMessageId === 'string' && replyMessageId ? { type: 'turn.succeeded', replyMessageId } : null;
  } catch {
    return null;
  }
}

/**
 * La conversation d'un objectif et Akari, par l'API. Le workflow d'Akari (la machine XState, l'IA, les
 * outils) tourne sur le serveur, un par objectif : le client envoie un message ou une réponse à une
 * demande d'accord, puis interroge l'état jusqu'au repos. Seul un objectif principal a une conversation
 * (une étape répond CONVERSATION_NOT_FOUND). Un flux annonce en direct la réponse d'Akari (`events`).
 */
@Injectable({ providedIn: 'root' })
export class AssistantApi {
  private readonly http = inject(HttpClient);
  private readonly streams = inject(ApiEventStream);
  private readonly url = `${inject(API_URL)}/v2/objectives`;

  private objective(objectiveId: string): string {
    return `${this.url}/${encodeURIComponent(objectiveId)}`;
  }

  /** GET /v2/objectives/{objectiveId}/conversation : les messages, dans l'ordre chronologique. */
  conversation(objectiveId: string): Promise<ConversationResponse> {
    return request(this.http.get<ConversationResponse>(`${this.objective(objectiveId)}/conversation`));
  }

  /** GET /v2/objectives/{objectiveId}/assistant : l'état du workflow (un tour interrompu reprend). */
  state(objectiveId: string): Promise<WorkflowState> {
    return request(this.http.get<WorkflowState>(`${this.objective(objectiveId)}/assistant`));
  }

  /**
   * GET …/assistant/events : ce que l'API annonce en direct pour cet objectif, tant qu'on y est abonné (le flux
   * est rouvert après une coupure : ApiEventStream). Il se termine sans rien dire si l'objectif n'a pas de
   * conversation à cette personne, ou si sa session prend fin ; ses pannes ne sont jamais une erreur.
   */
  events(objectiveId: string): Observable<AssistantEvent> {
    return this.streams.follow(`/v2/objectives/${encodeURIComponent(objectiveId)}/assistant/events`).pipe(
      map(toAssistantEvent),
      filter((event): event is AssistantEvent => event !== null),
    );
  }

  /** POST …/assistant/messages : le tour démarre (202), la réponse arrive par l'état. WORKFLOW_BUSY pendant un tour. */
  sendMessage(objectiveId: string, message: string): Promise<WorkflowState> {
    return request(this.http.post<WorkflowState>(`${this.objective(objectiveId)}/assistant/messages`, { message }));
  }

  /** POST …/assistant/permission : accepter ou refuser l'outil qui attend (NO_PENDING_PERMISSION s'il n'attend plus). */
  respondToPermission(objectiveId: string, granted: boolean, toolCallId?: string): Promise<WorkflowState> {
    return request(
      this.http.post<WorkflowState>(`${this.objective(objectiveId)}/assistant/permission`, {
        granted,
        ...(toolCallId ? { toolCallId } : {}),
      }),
    );
  }
}
