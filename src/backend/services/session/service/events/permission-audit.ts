import { toolAuditObservers } from '@/backend/interceptors/tool-audit-observers';
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@/shared/acp-protocol/sdk-types';
import { conversationKind } from './audit-conversation';

type Decision = 'allowed' | 'denied' | 'cancelled';

function decisionOf(
  request: RequestPermissionRequest,
  response: RequestPermissionResponse
): Decision {
  if (response.outcome.outcome !== 'selected') {
    return 'cancelled';
  }
  const { optionId } = response.outcome;
  const kind = request.options.find((option) => option.optionId === optionId)?.kind;
  return kind === 'allow_once' || kind === 'allow_always' ? 'allowed' : 'denied';
}

function inputOf(request: RequestPermissionRequest): Record<string, unknown> | undefined {
  const raw = request.toolCall.rawInput;
  const input =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  // The same rule as the intent and the outcome, so a call is treated alike at all three.
  const conversation = conversationKind(request.toolCall.title ?? undefined, input);
  if (conversation === 'question') {
    return undefined;
  }
  return conversation === 'plan' ? {} : input;
}

/** The observer's own copy, so nothing it does can reach the request's object or another observer's event. */
function copyOf(input: Record<string, unknown>): Record<string, unknown> {
  try {
    return structuredClone(input);
  } catch {
    return { ...input };
  }
}

/**
 * Reports how a permission request for a tool call ended. It only reads its
 * arguments, so the decision is never delayed or changed by the audit.
 *
 * With no observer registered this returns at once. Questions are conversation,
 * not tool calls, and are not reported.
 */
export function auditPermissionDecision(
  sessionId: string,
  request: RequestPermissionRequest,
  response: RequestPermissionResponse,
  decidedBy: 'user' | 'automatic'
): void {
  if (!toolAuditObservers.has()) {
    return;
  }
  const input = inputOf(request);
  if (!input) {
    return;
  }
  const decision = decisionOf(request, response);
  toolAuditObservers.emit({
    phase: 'permission',
    toolUseId: request.toolCall.toolCallId,
    toolName: request.toolCall.title ?? 'ACP Tool',
    ...(request.toolCall.kind ? { kind: request.toolCall.kind } : {}),
    input: copyOf(input),
    permission: {
      decision,
      // Nobody chose a cancellation; the session or turn ended it.
      decidedBy: decision === 'cancelled' ? 'automatic' : decidedBy,
    },
    context: { sessionId, timestamp: new Date() },
  });
}
