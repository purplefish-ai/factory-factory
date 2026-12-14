import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { useWorkspaceData } from './use-workspace-detail';

/**
 * A request to focus the composer once the selected chat can take input. `id`
 * 0 is the workspace entry; `from` is the element focused when the request was
 * made, so a chat that loads after the user moved on does not take focus back.
 */
export interface ComposerFocusRequest {
  id: number;
  from: Element | null;
}

/** The pending composer focus request, and the command that replaces it. */
export function useComposerFocusRequest() {
  const [request, setRequest] = useState<ComposerFocusRequest>(() => ({
    id: 0,
    from: document.activeElement,
  }));
  const requestFocus = useCallback(() => {
    const from = document.activeElement;
    setRequest((current) => ({ id: current.id + 1, from }));
  }, []);
  return { request, requestFocus };
}

function focusStillWanted({ from }: ComposerFocusRequest): boolean {
  const active = document.activeElement;
  return active === from || active === null || active === document.body;
}

/**
 * Focuses the composer once per request: when the workspace first shows a
 * loaded chat, and after the user opens or creates a chat. The composer is
 * disabled until the chat is connected and has loaded the selected session, so
 * focus waits for both.
 */
export function useAutoFocusChatInput({
  workspaceLoading,
  workspace,
  selectedDbSessionId,
  activeTabId,
  loadingSession,
  connected,
  runtimeSessionId,
  focusRequest,
  inputRef,
}: {
  workspaceLoading: boolean;
  workspace: ReturnType<typeof useWorkspaceData>['workspace'];
  selectedDbSessionId: string | null;
  activeTabId: string | null;
  loadingSession: boolean;
  connected: boolean;
  /** The session the chat state has loaded; until it is the selected one, the composer belongs to another. */
  runtimeSessionId: string | null;
  focusRequest: ComposerFocusRequest;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const fulfilledRequestRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      fulfilledRequestRef.current === focusRequest.id ||
      workspaceLoading ||
      !workspace ||
      !selectedDbSessionId ||
      activeTabId !== 'chat' ||
      loadingSession ||
      !connected ||
      runtimeSessionId !== selectedDbSessionId
    ) {
      return;
    }
    const previous = fulfilledRequestRef.current;
    fulfilledRequestRef.current = focusRequest.id;
    // Focus after the composer mounts. A cleanup before the timer fires (an
    // unmount, or a render that changes these inputs) cancels it and lets a
    // later run that still qualifies try again.
    let fired = false;
    const timer = setTimeout(() => {
      fired = true;
      const input = inputRef.current;
      if (input && focusStillWanted(focusRequest)) {
        input.focus();
        // The draft is the textarea's default value, which leaves the caret at
        // the start; continue typing where the draft ends.
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
    }, 0);
    return () => {
      if (!fired) {
        clearTimeout(timer);
        fulfilledRequestRef.current = previous;
      }
    };
  }, [
    focusRequest,
    selectedDbSessionId,
    activeTabId,
    loadingSession,
    connected,
    runtimeSessionId,
    workspaceLoading,
    workspace,
    inputRef,
  ]);
}
