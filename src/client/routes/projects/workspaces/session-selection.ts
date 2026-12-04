/**
 * Which chat session a workspace shows, as a function of the session list, the
 * user's last choice and a `?session=` link. `useSelectedSessionId` keeps the
 * state and reconciles it while rendering.
 */

export const PENDING_SELECTION_GRACE_MS = 5000;

interface ResolveSelectedSessionIdInput {
  currentSelectedDbSessionId: string | null;
  persistedSessionId: string | null;
  initialDbSessionId: string | null;
  sessionIds: readonly string[];
  pendingSelectionId?: string | null;
  pendingSelectionSetAtMs?: number | null;
  nowMs?: number;
}

export function resolveSelectedSessionId({
  currentSelectedDbSessionId,
  persistedSessionId,
  initialDbSessionId,
  sessionIds,
  pendingSelectionId,
  pendingSelectionSetAtMs,
  nowMs = Date.now(),
}: ResolveSelectedSessionIdInput): string | null {
  if (sessionIds.length === 0) {
    return currentSelectedDbSessionId;
  }

  const shouldPreservePendingSelection =
    pendingSelectionId != null &&
    currentSelectedDbSessionId === pendingSelectionId &&
    !sessionIds.includes(pendingSelectionId) &&
    pendingSelectionSetAtMs != null &&
    nowMs - pendingSelectionSetAtMs < PENDING_SELECTION_GRACE_MS;
  if (shouldPreservePendingSelection) {
    return currentSelectedDbSessionId;
  }

  if (currentSelectedDbSessionId && sessionIds.includes(currentSelectedDbSessionId)) {
    return currentSelectedDbSessionId;
  }

  if (persistedSessionId && sessionIds.includes(persistedSessionId)) {
    return persistedSessionId;
  }

  if (initialDbSessionId && sessionIds.includes(initialDbSessionId)) {
    return initialDbSessionId;
  }

  return sessionIds[0] ?? null;
}

/** A conversation link (`?session=`), identified per navigation so a repeated link applies again. */
export interface SessionLink {
  identity: string;
  sessionId: string;
}

export function getSessionLink(
  requestedSessionId: string | null,
  navigationKey: string | undefined
): SessionLink | null {
  return requestedSessionId
    ? { identity: `${navigationKey ?? ''}:${requestedSessionId}`, sessionId: requestedSessionId }
    : null;
}

export interface SessionSelectionInputs {
  workspaceId: string;
  sessionIds: readonly string[];
  initialDbSessionId: string | null;
  link: SessionLink | null;
}

export interface SessionSelectionState {
  selectedId: string | null;
  /** An explicit choice the session list has not caught up with yet, such as a new chat. */
  pending: { id: string; setAtMs: number } | null;
  /** The link the selection last followed; a link applies once, when its session is listed. */
  appliedLink: SessionLink | null;
  /** The inputs the selection was resolved against; null after an explicit choice. */
  resolvedFor: SessionSelectionInputs | null;
}

export function createSessionSelection(
  link: SessionLink | null,
  persistedSessionId: string | null,
  initialDbSessionId: string | null
): SessionSelectionState {
  return {
    selectedId: link?.sessionId ?? persistedSessionId ?? initialDbSessionId,
    pending: null,
    appliedLink: null,
    resolvedFor: null,
  };
}

/** The state after the user chooses a session (or clears the choice). */
export function chooseSession(
  state: SessionSelectionState,
  id: string | null,
  nowMs: number
): SessionSelectionState {
  return {
    ...state,
    selectedId: id,
    pending: id ? { id, setAtMs: nowMs } : null,
    resolvedFor: null,
  };
}

function sameInputs(a: SessionSelectionInputs, b: SessionSelectionInputs): boolean {
  return (
    a.workspaceId === b.workspaceId &&
    a.initialDbSessionId === b.initialDbSessionId &&
    a.link?.identity === b.link?.identity &&
    a.sessionIds.length === b.sessionIds.length &&
    a.sessionIds.every((id, index) => id === b.sessionIds[index])
  );
}

/**
 * Resolves the selection against new inputs, or returns `state` itself when
 * they are unchanged and no pending choice has outlived its grace period, so a
 * caller can adjust state while rendering. Session lists compare by value:
 * callers may build a new array each render.
 */
export function reconcileSessionSelection(
  state: SessionSelectionState,
  inputs: SessionSelectionInputs,
  readPersistedSessionId: () => string | null,
  nowMs: number
): SessionSelectionState {
  const pendingExpired =
    state.pending !== null && nowMs - state.pending.setAtMs >= PENDING_SELECTION_GRACE_MS;
  if (state.resolvedFor && sameInputs(state.resolvedFor, inputs) && !pendingExpired) {
    return state;
  }
  const { link, sessionIds } = inputs;
  const appliedLink = link ? state.appliedLink : null;
  if (link && link.identity !== appliedLink?.identity && sessionIds.includes(link.sessionId)) {
    return { selectedId: link.sessionId, pending: null, appliedLink: link, resolvedFor: inputs };
  }
  // A listed or expired choice is no longer pending; an expired one is never preserved again.
  const pending =
    pendingExpired || (state.pending && sessionIds.includes(state.pending.id))
      ? null
      : state.pending;
  const selectedId = resolveSelectedSessionId({
    currentSelectedDbSessionId: state.selectedId,
    persistedSessionId: readPersistedSessionId(),
    initialDbSessionId: inputs.initialDbSessionId,
    sessionIds,
    pendingSelectionId: pending?.id,
    pendingSelectionSetAtMs: pending?.setAtMs,
    nowMs,
  });
  return { selectedId, pending, appliedLink, resolvedFor: inputs };
}
