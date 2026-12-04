import { useCallback, useEffect, useState } from 'react';

/**
 * How long a workspace counts as needing attention (30 seconds)
 */
const ATTENTION_DURATION_MS = 30_000;

/**
 * Tracks which workspaces need user attention, for the "next workspace that
 * needs input" shortcut. This is event-driven and synchronized with the
 * notification sound. The workspace being viewed never needs attention:
 * opening one clears it while rendering.
 */
export function useWorkspaceAttention(currentWorkspaceId: string | undefined) {
  const [attentionWorkspaces, setAttentionWorkspaces] = useState<ReadonlyMap<string, number>>(
    () => new Map()
  );

  if (currentWorkspaceId && attentionWorkspaces.has(currentWorkspaceId)) {
    const next = new Map(attentionWorkspaces);
    next.delete(currentWorkspaceId);
    setAttentionWorkspaces(next);
  }

  useEffect(() => {
    const handleAttentionRequest = (event: CustomEvent<{ workspaceId: string }>) => {
      const { workspaceId } = event.detail;
      const timestamp = Date.now();

      setAttentionWorkspaces((prev) => {
        const next = new Map(prev);
        next.set(workspaceId, timestamp);
        return next;
      });
    };

    window.addEventListener(
      'workspace-attention-required',
      handleAttentionRequest as EventListener
    );

    return () => {
      window.removeEventListener(
        'workspace-attention-required',
        handleAttentionRequest as EventListener
      );
    };
  }, []);

  // Clean up expired attention markers every second
  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      setAttentionWorkspaces((prev) => {
        const next = new Map(prev);
        let changed = false;

        for (const [workspaceId, timestamp] of next.entries()) {
          if (now - timestamp > ATTENTION_DURATION_MS) {
            next.delete(workspaceId);
            changed = true;
          }
        }

        return changed ? next : prev;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, []);

  return useCallback(
    (workspaceId: string): boolean => {
      const timestamp = attentionWorkspaces.get(workspaceId);
      if (!timestamp) {
        return false;
      }

      const elapsed = Date.now() - timestamp;
      return elapsed < ATTENTION_DURATION_MS;
    },
    [attentionWorkspaces]
  );
}
