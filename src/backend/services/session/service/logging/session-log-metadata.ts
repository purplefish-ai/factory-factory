function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function label(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,96}$/.test(value) ? value : undefined;
}

function count(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
}

// Error messages and stacks may contain submitted text. Keep only structured
// identifiers so dispatch, resume and trace diagnostics share the same boundary.
function diagnosticName(name: unknown) {
  return typeof name === 'string' && /^[A-Za-z]{0,60}Error$/.test(name) ? name : undefined;
}

function diagnosticCode(code: unknown) {
  if (
    typeof code === 'string' &&
    /^(P[0-9]{4}|SQLITE_[A-Z_]{1,32}|E[A-Z]{2,24}|ERR_[A-Z_]{1,48})$/.test(code)
  ) {
    return code;
  }
  return count(code);
}

export function sessionErrorMetadata(error: unknown) {
  return {
    errorName: error instanceof Error ? (diagnosticName(error.name) ?? 'Error') : 'UnknownError',
    errorCode: isRecord(error) ? diagnosticCode(error.code) : undefined,
    causeName:
      error instanceof Error && error.cause instanceof Error
        ? diagnosticName(error.cause.name)
        : undefined,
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
    errorName: diagnosticName(payload.errorName),
    errorCode: diagnosticCode(payload.errorCode),
    causeName: diagnosticName(payload.causeName),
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
