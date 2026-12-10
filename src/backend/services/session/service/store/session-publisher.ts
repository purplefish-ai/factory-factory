import { sessionEventBus } from '@/backend/services/session/service/event-bus/session-event-bus';
import { sessionFileLogger } from '@/backend/services/session/service/logging/session-file-logger.service';
import type { ChatMessage, SessionDeltaEvent, WebSocketMessage } from '@/shared/acp-protocol';
import { visibleQueue } from './session-queue';
import { buildSnapshotMessages } from './session-replay-builder';
import type { SessionStore, SnapshotReason } from './session-store.types';
import { normalizeTranscript } from './session-transcript';

export class SessionPublisher {
  private logParityTrace(sessionId: string, data: Record<string, unknown>): void {
    sessionFileLogger.log(sessionId, 'INFO', {
      type: 'parity_trace',
      ...data,
    });
  }

  getParityLogger(): (sessionId: string, data: Record<string, unknown>) => void {
    return (sessionId: string, data: Record<string, unknown>) => {
      this.logParityTrace(sessionId, data);
    };
  }

  forwardSnapshot(
    store: SessionStore,
    options?: {
      loadRequestId?: string;
      reason?: SnapshotReason;
      includeParitySnapshot?: boolean;
      removedMessageIds?: string[];
      resetTranscript?: boolean;
    }
  ): void {
    // Building a snapshot walks the whole transcript. Unviewed sessions skip it:
    // a client that starts viewing hydrates through load_session, which replays
    // the current store. Load replies always go out.
    if (!options?.loadRequestId && sessionEventBus.hasNoViewers(store.sessionId)) {
      return;
    }
    const snapshotMessages = buildSnapshotMessages(store);
    const payload: WebSocketMessage = {
      type: 'session_snapshot',
      ...(options?.resetTranscript ? { resetTranscript: true } : {}),
      ...(options?.removedMessageIds ? { removedMessageIds: options.removedMessageIds } : {}),
      messages: snapshotMessages,
      queuedMessages: visibleQueue(store),
      pendingInteractiveRequest: store.pendingInteractiveRequest,
      sessionRuntime: store.runtime,
      taskPlan: store.taskPlan ? structuredClone(store.taskPlan) : null,
      ...(store.acpPlans && { acpPlans: store.acpPlans }),
      ...(options?.loadRequestId ? { loadRequestId: options.loadRequestId } : {}),
    };

    if (options?.includeParitySnapshot) {
      this.logParityTrace(store.sessionId, {
        path: 'snapshot',
        reason: options.reason ?? 'manual_emit',
        loadRequestId: options.loadRequestId ?? null,
        queuedCount: payload.queuedMessages.length,
        snapshot: normalizeTranscript(snapshotMessages),
      });
    }

    sessionEventBus.publishToSession(store.sessionId, payload);
  }

  /**
   * Publish the authoritative queue. Queue-only changes use this small delta
   * instead of a snapshot, which would rebuild and resend the transcript window.
   */
  forwardQueue(store: SessionStore): void {
    this.emitDelta(store.sessionId, { type: 'queue_updated', queuedMessages: visibleQueue(store) });
  }

  /** Publish one committed transcript entry and the queue that remains after it. */
  forwardCommittedMessage(store: SessionStore, chatMessage: ChatMessage): void {
    this.emitDelta(store.sessionId, {
      type: 'transcript_message_committed',
      chatMessage,
      queuedMessages: visibleQueue(store),
    });
  }

  /** Publish the authoritative pending interactive request (or its absence). */
  forwardPendingRequest(store: SessionStore): void {
    this.emitDelta(store.sessionId, {
      type: 'pending_request_updated',
      pendingInteractiveRequest: store.pendingInteractiveRequest,
    });
  }

  emitDelta(sessionId: string, event: SessionDeltaEvent): void {
    const payload: WebSocketMessage = {
      type: 'session_delta',
      data: event,
    };
    sessionEventBus.publishToSession(sessionId, payload);
  }
}
