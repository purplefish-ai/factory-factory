// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAutoFocusChatInput } from './use-auto-focus-chat-input';
import type { useWorkspaceData } from './use-workspace-detail';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

type Workspace = ReturnType<typeof useWorkspaceData>['workspace'];
const workspace = { id: 'ws' } as unknown as Workspace;

function Probe({
  sessionId = 'session-1',
  loadingSession = false,
  connected = true,
  input,
}: {
  sessionId?: string;
  loadingSession?: boolean;
  connected?: boolean;
  input: React.RefObject<HTMLTextAreaElement | null>;
}) {
  useAutoFocusChatInput({
    workspaceLoading: false,
    workspace,
    selectedDbSessionId: sessionId,
    activeTabId: 'chat',
    loadingSession,
    connected,
    inputRef: input,
  });
  return null;
}

let root: Root;
const input = createRef<HTMLTextAreaElement>();
const focus = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  (input as { current: HTMLTextAreaElement | null }).current = {
    focus,
  } as unknown as HTMLTextAreaElement;
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  focus.mockReset();
});

it('focuses the composer once when the chat first shows a loaded session', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();

  await act(() => root.render(<Probe input={input} sessionId="session-2" />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it('clears its pending focus timer on unmount', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => root.unmount());
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
  root = createRoot(document.createElement('div'));
});

it('still focuses once when its inputs change before the timer fires', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => root.render(<Probe input={input} sessionId="session-2" />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it('does not focus a chat that started loading before the timer fired', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => root.render(<Probe input={input} loadingSession />));
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();

  await act(() => root.render(<Probe input={input} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it('waits for the chat to connect before using its one focus', async () => {
  await act(() => root.render(<Probe input={input} connected={false} />));
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();

  await act(() => root.render(<Probe input={input} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});
