// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  type ComposerFocusRequest,
  useAutoFocusChatInput,
  useComposerFocusRequest,
} from './use-auto-focus-chat-input';
import type { useWorkspaceData } from './use-workspace-detail';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

type Workspace = ReturnType<typeof useWorkspaceData>['workspace'];
const workspace = { id: 'ws' } as unknown as Workspace;
const entry: ComposerFocusRequest = { id: 0, from: null };

function Probe({
  sessionId = 'session-1',
  runtimeSessionId = sessionId,
  loadingSession = false,
  connected = true,
  request = entry,
  input,
}: {
  sessionId?: string;
  runtimeSessionId?: string | null;
  loadingSession?: boolean;
  connected?: boolean;
  request?: ComposerFocusRequest;
  input: React.RefObject<HTMLTextAreaElement | null>;
}) {
  useAutoFocusChatInput({
    workspaceLoading: false,
    workspace,
    selectedDbSessionId: sessionId,
    activeTabId: 'chat',
    loadingSession,
    connected,
    runtimeSessionId,
    focusRequest: request,
    inputRef: input,
  });
  return null;
}

let root: Root;
const input = createRef<HTMLTextAreaElement>();
const focus = vi.fn();
const setSelectionRange = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  (input as { current: HTMLTextAreaElement | null }).current = {
    focus,
    setSelectionRange,
    value: '',
  } as unknown as HTMLTextAreaElement;
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  focus.mockReset();
  setSelectionRange.mockReset();
  document.body.replaceChildren();
});

function focusedButton(label: string) {
  const button = document.createElement('button');
  button.textContent = label;
  document.body.append(button);
  button.focus();
  return button;
}

it('focuses the composer once when the chat first shows a loaded session', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();

  await act(() => root.render(<Probe input={input} sessionId="session-2" />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it('places the caret at the end of a restored draft', async () => {
  const textarea = document.createElement('textarea');
  textarea.defaultValue = 'half-written message';
  document.body.append(textarea);
  const real = createRef<HTMLTextAreaElement>();
  (real as { current: HTMLTextAreaElement | null }).current = textarea;

  await act(() => root.render(<Probe input={real} />));
  await act(() => vi.runAllTimers());

  expect(document.activeElement).toBe(textarea);
  expect(textarea.selectionStart).toBe(textarea.value.length);
  expect(textarea.selectionEnd).toBe(textarea.value.length);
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

it('focuses a chat the user opened once that chat has loaded, not while the previous one shows', async () => {
  await act(() => root.render(<Probe input={input} />));
  await act(() => vi.runAllTimers());
  focus.mockClear();

  const tab = focusedButton('Chat 2');
  const request = { id: 1, from: tab };
  // The previous chat is still connected and loaded when the selection changes.
  await act(() =>
    root.render(
      <Probe input={input} sessionId="session-2" runtimeSessionId="session-1" request={request} />
    )
  );
  await act(() => vi.runAllTimers());
  await act(() =>
    root.render(
      <Probe
        input={input}
        sessionId="session-2"
        runtimeSessionId={null}
        loadingSession
        request={request}
      />
    )
  );
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();

  await act(() => root.render(<Probe input={input} sessionId="session-2" request={request} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();

  // Later renders of the same request do not focus again.
  await act(() => root.render(<Probe input={input} sessionId="session-2" request={request} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});

it('leaves focus where the user moved it while the opened chat loaded', async () => {
  const tab = focusedButton('Chat 2');
  await act(() =>
    root.render(
      <Probe
        input={input}
        sessionId="session-2"
        runtimeSessionId={null}
        loadingSession
        request={{ id: 1, from: tab }}
      />
    )
  );
  focusedButton('Files');
  await act(() =>
    root.render(<Probe input={input} sessionId="session-2" request={{ id: 1, from: tab }} />)
  );
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
});

function EntryProbe({
  loadingSession,
  input,
}: {
  loadingSession: boolean;
  input: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const { request } = useComposerFocusRequest();
  return <Probe input={input} loadingSession={loadingSession} request={request} />;
}

it('does not take focus back on entry when the user moved into another field while the chat loaded', async () => {
  focusedButton('Open workspace');
  await act(() => root.render(<EntryProbe input={input} loadingSession />));
  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  await act(() => root.render(<EntryProbe input={input} loadingSession={false} />));
  await act(() => vi.runAllTimers());
  expect(focus).not.toHaveBeenCalled();
});

it('focuses on entry when focus stayed where the workspace was opened from', async () => {
  focusedButton('Open workspace');
  await act(() => root.render(<EntryProbe input={input} loadingSession />));
  await act(() => root.render(<EntryProbe input={input} loadingSession={false} />));
  await act(() => vi.runAllTimers());
  expect(focus).toHaveBeenCalledOnce();
});
