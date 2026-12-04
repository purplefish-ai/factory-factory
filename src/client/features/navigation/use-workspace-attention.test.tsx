// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { workspaceAttentionEvents } from '@/client/lib/workspace-attention-events';
import { useWorkspaceAttention } from './use-workspace-attention';

let needsAttention: (workspaceId: string) => boolean = () => false;
function Probe({ currentWorkspaceId }: { currentWorkspaceId?: string }) {
  needsAttention = useWorkspaceAttention(currentWorkspaceId);
  return null;
}
function requestAttention(workspaceId: string) {
  workspaceAttentionEvents.dispatch({ workspaceId });
}

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('marks requested workspaces except the one being viewed, and clears one when it is opened', async () => {
  const root = createRoot(document.createElement('div'));
  try {
    await act(() => root.render(<Probe currentWorkspaceId="viewed" />));
    await act(() => {
      requestAttention('viewed');
      requestAttention('other');
    });
    expect(needsAttention('viewed')).toBe(false);
    expect(needsAttention('other')).toBe(true);
    await act(() => root.render(<Probe currentWorkspaceId="other" />));
    expect(needsAttention('other')).toBe(false);
    await act(() => root.render(<Probe />));
    expect(needsAttention('other')).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});

it('lets attention expire after 30 seconds', async () => {
  vi.useFakeTimers();
  const root = createRoot(document.createElement('div'));
  try {
    await act(() => root.render(<Probe />));
    await act(() => requestAttention('waiting'));
    expect(needsAttention('waiting')).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_000);
    });
    expect(needsAttention('waiting')).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(needsAttention('waiting')).toBe(false);
  } finally {
    await act(() => root.unmount());
  }
});
