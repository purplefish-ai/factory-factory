// @vitest-environment jsdom
import { createRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceChat, type WorkspaceChatProps } from './workspace-chat-slot';
import type { ChatContentProps } from './workspace-detail-chat-content';

const session = vi.hoisted(() => ({
  runtimeSessionId: null as string | null,
  sessionStatus: { phase: 'ready' },
  messages: [],
}));
const content = vi.hoisted(() => vi.fn((_props: ChatContentProps) => null));

vi.mock('@/client/features/chat', () => ({
  useChatSessionState: () => ({
    ...session,
    processStatus: { state: 'alive' },
  }),
}));
vi.mock('./workspace-detail-chat-content', async () => ({
  ChatContent: (await vi.importActual<typeof import('react')>('react')).memo(content),
}));
vi.mock('./workspace-chat-image-drop-zone', () => ({
  WorkspaceChatImageDropZone: ({ children }: { children: ReactNode }) => children,
}));

it.each([
  { positionReady: true, runtimeSessionId: 'session-1', ready: true },
  { positionReady: true, runtimeSessionId: 'previous-session', ready: false },
  { positionReady: true, runtimeSessionId: null, ready: false },
  { positionReady: false, runtimeSessionId: 'session-1', ready: false },
])(
  'readies the transcript only for stored positions and the selected session: %j',
  ({ positionReady, runtimeSessionId, ready }) => {
    session.runtimeSessionId = runtimeSessionId;
    const props: WorkspaceChatProps = {
      workspace: { workspaceId: 'workspace-1', initBanner: null, isScriptFailed: false },
      sessionId: 'session-1',
      inputRef: createRef(),
      issueAutoStart: false,
      active: true,
      position: { ready: positionReady, initialPosition: null, onPositionChange: () => undefined },
    };
    const root = createRoot(document.createElement('div'));
    try {
      flushSync(() => root.render(<WorkspaceChat {...props} />));
      expect(content.mock.lastCall?.[0].scroll).toMatchObject({
        identity: 'workspace-1/main/session-1',
        ready,
      });
    } finally {
      flushSync(() => root.unmount());
    }
  }
);

it('skips unchanged visible fields from a fresh context and forwards a changed input ref', () => {
  content.mockClear();
  session.runtimeSessionId = 'session-1';
  const props: WorkspaceChatProps = {
    workspace: { workspaceId: 'workspace-1', initBanner: null, isScriptFailed: false },
    sessionId: 'session-1',
    inputRef: createRef(),
    issueAutoStart: false,
    active: true,
    position: { ready: true, initialPosition: null, onPositionChange: () => undefined },
  };
  const root = createRoot(document.createElement('div'));
  try {
    flushSync(() => root.render(<WorkspaceChat {...props} />));
    flushSync(() => root.render(<WorkspaceChat {...props} position={{ ...props.position }} />));
    expect(content).toHaveBeenCalledTimes(1);
    expect(content.mock.lastCall?.[0].inputRef).toBe(props.inputRef);
    const inputRef = createRef<HTMLTextAreaElement>();
    flushSync(() => root.render(<WorkspaceChat {...props} inputRef={inputRef} />));
    expect(content).toHaveBeenCalledTimes(2);
    expect(content.mock.lastCall?.[0].inputRef).toBe(inputRef);
  } finally {
    flushSync(() => root.unmount());
  }
});
