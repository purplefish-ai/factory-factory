import { type RefObject, useEffect, useRef } from 'react';
import type { useWorkspaceData } from './use-workspace-detail';

/** Focuses the composer once, when the workspace first shows a loaded chat. */
export function useAutoFocusChatInput({
  workspaceLoading,
  workspace,
  selectedDbSessionId,
  activeTabId,
  loadingSession,
  connected,
  inputRef,
}: {
  workspaceLoading: boolean;
  workspace: ReturnType<typeof useWorkspaceData>['workspace'];
  selectedDbSessionId: string | null;
  activeTabId: string | null;
  loadingSession: boolean;
  /** The composer is disabled while the chat is disconnected, so focus waits for it. */
  connected: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const hasFocusedOnEntryRef = useRef(false);
  useEffect(() => {
    if (
      hasFocusedOnEntryRef.current ||
      workspaceLoading ||
      !workspace ||
      !selectedDbSessionId ||
      activeTabId !== 'chat' ||
      loadingSession ||
      !connected
    ) {
      return;
    }
    hasFocusedOnEntryRef.current = true;
    // Focus after the composer mounts. A cleanup before the timer fires (an
    // unmount, or a render that changes these inputs) cancels it and lets a
    // later run that still qualifies try again.
    let focused = false;
    const timer = setTimeout(() => {
      focused = true;
      inputRef.current?.focus();
    }, 0);
    return () => {
      if (!focused) {
        clearTimeout(timer);
        hasFocusedOnEntryRef.current = false;
      }
    };
  }, [
    selectedDbSessionId,
    activeTabId,
    loadingSession,
    connected,
    workspaceLoading,
    workspace,
    inputRef,
  ]);
}
