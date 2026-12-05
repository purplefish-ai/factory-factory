import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatestRef } from '@/client/hooks/use-stable-callback';
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/client/lib/browser-storage';
import {
  chooseSession,
  createSessionSelection,
  getSessionLink,
  reconcileSessionSelection,
  type SessionLink,
} from './session-selection';

const SESSION_TAB_STORAGE_PREFIX = 'workspace-selected-session-';

/**
 * The workspace's selected chat session. The selection follows the session
 * list and a `?session=` link while rendering, so no commit shows a session
 * the list no longer has; an explicit choice is remembered per workspace.
 */
export function useSelectedSessionId(
  workspaceId: string,
  initialDbSessionId: string | null,
  sessionIds: readonly string[],
  requestedSessionId: string | null = null,
  onLinkedSession?: () => void,
  requestedNavigationKey?: string
) {
  const storageKey = `${SESSION_TAB_STORAGE_PREFIX}${workspaceId}`;
  const link = getSessionLink(requestedSessionId, requestedNavigationKey);
  const [state, setState] = useState(() =>
    createSessionSelection(link, readStorageItem(storageKey), initialDbSessionId)
  );
  const selection = reconcileSessionSelection(
    state,
    { workspaceId, sessionIds, initialDbSessionId, link },
    () => readStorageItem(storageKey),
    Date.now()
  );
  if (selection !== state) {
    setState(selection);
  }

  // Following a link is the external change (navigation plus the loaded session
  // list), so its side effects run once the selection that followed it commits.
  const { appliedLink } = selection;
  const onLinkedSessionRef = useLatestRef(onLinkedSession);
  const announcedLink = useRef<SessionLink | null>(null);
  useEffect(() => {
    if (!appliedLink || announcedLink.current === appliedLink) {
      return;
    }
    announcedLink.current = appliedLink;
    writeStorageItem(storageKey, appliedLink.sessionId);
    onLinkedSessionRef.current?.();
  }, [appliedLink, storageKey, onLinkedSessionRef]);

  const setSelectedDbSessionId = useCallback(
    (id: string | null) => {
      setState((previous) => chooseSession(previous, id, Date.now()));
      if (id) {
        writeStorageItem(storageKey, id);
      } else {
        removeStorageItem(storageKey);
      }
    },
    [storageKey]
  );

  return { selectedDbSessionId: selection.selectedId, setSelectedDbSessionId };
}
