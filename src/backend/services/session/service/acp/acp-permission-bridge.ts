import { createLogger } from '@/backend/services/logger.service';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@/shared/acp-protocol/sdk-types';

const logger = createLogger('acp-permission-bridge');

interface PendingPermission {
  resolve: (response: RequestPermissionResponse) => void;
  params: RequestPermissionRequest;
}

type ToolUserInputAnswers = Record<string, string[]>;

/**
 * Promise-based bridge for ACP permission requests.
 *
 * When `AcpClientHandler.requestPermission()` is called by the ACP SDK, it creates a
 * Promise via `waitForUserResponse` that suspends until the user responds via WebSocket.
 * The frontend sends the user's choice back through `resolvePermission`, which resolves
 * the suspended Promise with the selected optionId.
 *
 * Lifecycle:
 *   1. ACP SDK calls requestPermission -> handler calls waitForUserResponse -> Promise created
 *   2. Frontend receives permission_request event -> user picks an option
 *   3. WebSocket handler calls resolvePermission -> Promise resolves -> SDK receives response
 *   4. On session cancel/stop -> cancelAll resolves all pending with cancelled outcome
 */
export class AcpPermissionBridge {
  private readonly pending = new Map<string, PendingPermission>();

  constructor(
    private readonly onCancelled?: (requestId: string) => void,
    private readonly automaticPermission?: (
      params: RequestPermissionRequest
    ) => RequestPermissionResponse | undefined,
    /** Told how each request ended. It must not throw or wait: it only observes. */
    private readonly onDecided?: (
      params: RequestPermissionRequest,
      response: RequestPermissionResponse,
      decidedBy: 'user' | 'automatic'
    ) => void
  ) {}

  resolveAutomaticPermission(
    params: RequestPermissionRequest
  ): RequestPermissionResponse | undefined {
    const response = this.automaticPermission?.(params);
    if (response) {
      this.decided(params, response, 'automatic');
    }
    return response;
  }

  private decided(
    params: RequestPermissionRequest,
    response: RequestPermissionResponse,
    decidedBy: 'user' | 'automatic'
  ): void {
    try {
      this.onDecided?.(params, response, decidedBy);
    } catch (error) {
      logger.warn('Failed to report permission decision', { error });
    }
  }

  /**
   * Called by AcpClientHandler.requestPermission().
   * Creates a Promise that suspends until the user responds.
   */
  waitForUserResponse(
    requestId: string,
    params: RequestPermissionRequest
  ): Promise<RequestPermissionResponse> {
    const automatic = this.resolveAutomaticPermission(params);
    if (automatic) {
      return Promise.resolve(automatic);
    }
    return new Promise<RequestPermissionResponse>((resolve) => {
      const existing = this.pending.get(requestId);
      if (existing) {
        const replaced: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
        existing.resolve(replaced);
        this.decided(existing.params, replaced, 'automatic');
      }

      this.pending.set(requestId, { resolve, params });
    });
  }

  /**
   * Called by permission-response.handler.ts when user selects an option.
   * Resolves the suspended Promise with the selected optionId.
   * Returns false if no pending request found for this requestId.
   */
  resolvePermission(requestId: string, optionId: string, answers?: ToolUserInputAnswers): boolean {
    const entry = this.pending.get(requestId);
    if (!entry?.params.options.some((option) => option.optionId === optionId)) {
      return false;
    }

    this.pending.delete(requestId);
    const response: RequestPermissionResponse = {
      ...(answers && Object.keys(answers).length > 0
        ? {
            _meta: {
              factoryFactory: {
                toolUserInputAnswers: answers,
              },
            },
          }
        : {}),
      outcome: {
        outcome: 'selected',
        optionId,
      },
    };
    entry.resolve(response);
    this.decided(entry.params, response, 'user');
    return true;
  }

  /** Cancel one request without changing the other pending requests. */
  cancelPermission(requestId: string): void {
    const entry = this.pending.get(requestId);
    if (!entry) {
      return;
    }
    this.pending.delete(requestId);
    this.finishCancellation(requestId, entry);
  }

  /**
   * Called when session is cancelled/stopped.
   * Resolves all pending Promises with cancelled outcome.
   */
  cancelAll(): void {
    const entries = [...this.pending.entries()];
    this.pending.clear();
    for (const [requestId, entry] of entries) {
      this.finishCancellation(requestId, entry);
    }
  }

  private finishCancellation(requestId: string, entry: PendingPermission): void {
    const cancelled: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } };
    entry.resolve(cancelled);
    this.decided(entry.params, cancelled, 'automatic');
    try {
      this.onCancelled?.(requestId);
    } catch (error) {
      logger.warn('Failed to deliver permission cancellation', { requestId, error });
    }
  }

  /**
   * Check if there is a pending permission request.
   */
  hasPending(requestId: string): boolean {
    return this.pending.has(requestId);
  }

  /**
   * Get count of pending requests (for diagnostics).
   */
  get pendingCount(): number {
    return this.pending.size;
  }
}
