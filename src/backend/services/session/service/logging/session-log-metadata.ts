function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function label(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(value) ? value : undefined;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

// Errors may embed the prompt in both their message and their stack.
export function sessionErrorMetadata(error: unknown) {
  const code = isRecord(error) ? error.code : undefined;
  return {
    errorName: error instanceof Error ? label(error.name) : undefined,
    errorCode: label(code) ?? count(code),
  };
}

// Provider echoes, replay fragments and parity snapshots can all contain user
// input. Build a fresh diagnostic record so new payload shapes stay private.
export function sessionLogMetadata(payload: unknown) {
  if (!isRecord(payload)) {
    return {};
  }
  const delta = payload.type === 'session_delta' ? payload.data : payload.delta;
  const event = isRecord(delta) ? delta : payload;
  return {
    type: label(payload.type),
    event: label(payload.event),
    providerSessionId: label(payload.providerSessionId),
    subagentId: label(payload.subagentId),
    toolCallId: label(payload.toolCallId),
    outcome: label(payload.outcome),
    errorName: label(payload.errorName),
    errorCode: label(payload.errorCode) ?? count(payload.errorCode),
    eventType: label(payload.eventType),
    sessionUpdate: label(payload.sessionUpdate),
    deltaType: isRecord(delta) ? label(delta.type) : undefined,
    deltaIndex: count(payload.deltaIndex),
    deltaCount: count(payload.deltaCount),
    newState: label(event.newState),
    queuedCount: Array.isArray(event.queuedMessages)
      ? event.queuedMessages.length
      : count(payload.queuedCount),
    messageCount: Array.isArray(payload.messages) ? payload.messages.length : undefined,
    replayEventCount: Array.isArray(payload.replayEvents)
      ? payload.replayEvents.length
      : count(payload.replayEventCount),
    exitCode: count(payload.exitCode),
  };
}
