import type { Decorator, Meta, StoryObj } from '@storybook/react';
import { expect, fn, waitFor } from 'storybook/test';
import { projectAcpTranscriptUpdates } from '@/client/features/chat';
import {
  SubagentTranscriptContent,
  type SubagentTranscriptState,
} from './subagent-transcript-content';
import type { SubagentSelection } from './types';

const transcriptMessages = projectAcpTranscriptUpdates([
  {
    sessionUpdate: 'user_message_chunk',
    content: { type: 'text', text: 'Review the authentication boundary for privilege leaks.' },
  },
  {
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'I will trace the request through the authorization layer.' },
  },
  {
    sessionUpdate: 'agent_message_chunk',
    content: {
      type: 'text',
      text: 'The workspace permission check is applied before the protected resource is loaded.',
    },
  },
]);

function selection(
  status: SubagentSelection['subagent']['status'],
  overrides: Partial<SubagentSelection['subagent']> = {}
): SubagentSelection {
  return {
    parentSessionId: 'session-1',
    parentSessionName: 'Session 1',
    subagent: {
      model: 'claude-sonnet-4-6',
      id: `security-${status}`,
      name: 'Security review',
      status,
      createdAt: '2026-08-08T11:50:00.000Z',
      updatedAt: '2026-08-08T11:59:00.000Z',
      completedAt:
        status === 'completed' || status === 'failed' ? '2026-08-08T11:59:00.000Z' : null,
      latestActivity: status === 'running' ? 'Tracing authorization checks' : null,
      resultPreview: status === 'completed' ? 'No privilege leak found.' : null,
      ...overrides,
    },
  };
}

const readyState: SubagentTranscriptState = {
  kind: 'ready',
  messages: transcriptMessages,
  hasOlder: true,
  loadingOlder: false,
  onLoadOlder: fn(),
};

const desktop: Decorator = (Story) => (
  <div className="h-[640px] w-[900px] max-w-[calc(100vw-2rem)] overflow-hidden border bg-background shadow-sm">
    <Story />
  </div>
);

const narrow: Decorator = (Story) => (
  <div className="h-[640px] w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden border bg-background shadow-sm">
    <Story />
  </div>
);

const meta = {
  title: 'Chat/Subagents/SubagentTranscriptView',
  component: SubagentTranscriptContent,
  args: {
    workspaceId: 'workspace-1',
    selection: selection('running'),
    state: readyState,
  },
  parameters: { layout: 'centered' },
} satisfies Meta<typeof SubagentTranscriptContent>;

export default meta;
type Story = StoryObj<typeof meta>;

function story(
  selected: SubagentSelection,
  state: SubagentTranscriptState,
  decorator: Decorator
): Story {
  return { args: { selection: selected, state }, decorators: [decorator] };
}

export const ActiveLiveDesktop = story(selection('running'), readyState, desktop);
export const ActiveLiveNarrow = story(selection('running'), readyState, narrow);

const streamedState: SubagentTranscriptState = {
  ...readyState,
  hasOlder: false,
  messages: projectAcpTranscriptUpdates(
    [
      'I',
      '’m',
      ' using',
      ' **Iron',
      ' Fil',
      'let**',
      '’s ship',
      '-change',
      ' workflow.\n\n',
      '- Verify the ',
      '`setup` script.\n',
      '- Open the pull request.',
    ].map((text) => ({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    }))
  ),
};

export const DirectedAssignment: Story = {
  ...story(
    selection('running'),
    {
      ...readyState,
      hasOlder: false,
      messages: projectAcpTranscriptUpdates([
        {
          sessionUpdate: 'session_message',
          messageId: 'assignment',
          senderSessionId: 'parent',
          recipientSessionId: 'subagent',
          content: [{ type: 'text', text: 'Review the proposed change' }],
        },
        {
          sessionUpdate: 'session_message_chunk',
          messageId: 'assignment',
          content: { type: 'text', text: ' and verify the tests.' },
        },
      ]),
    },
    narrow
  ),
  play: async ({ canvas }) => {
    await waitFor(async () => {
      await expect(canvas.getByText('Message between sessions')).toBeVisible();
      await expect(
        canvas.getByText('Review the proposed change and verify the tests.')
      ).toBeVisible();
    });
  },
};

export const StreamedReplyDesktop = story(selection('running'), streamedState, desktop);
export const StreamedReplyNarrow = story(selection('running'), streamedState, narrow);

export const RestoredReadingWide: Story = {
  args: {
    selection: selection('completed'),
    state: {
      ...readyState,
      hasOlder: false,
      messages: Array.from({ length: 20 }, (_, index) =>
        projectAcpTranscriptUpdates([
          {
            sessionUpdate: 'agent_message_chunk',
            content: {
              type: 'text',
              text: `Review step ${index + 1}: ${'The workspace permission check is applied before the protected resource is loaded. '.repeat(6)}`,
            },
          },
        ]).map((message) => ({ ...message, id: `review-${index}-${message.id}` }))
      ).flat(),
    },
    scroll: {
      ready: true,
      initialPosition: { intent: 'reading', top: 420, left: 0 },
      onPositionChange: fn(),
    },
  },
  decorators: [
    (Story) => (
      <div className="h-[640px] w-[1400px] max-w-[calc(100vw-2rem)] border">
        <Story />
      </div>
    ),
  ],
};

export const RefinedBashInput = story(
  selection('completed'),
  {
    ...readyState,
    hasOlder: false,
    messages: projectAcpTranscriptUpdates([
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'bash-1',
        title: 'Terminal',
        _meta: { claudeCode: { toolName: 'Bash' } },
        rawInput: {},
        status: 'pending',
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bash-1',
        rawInput: { command: 'git status --short', description: 'Inspect working tree changes' },
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'bash-1',
        status: 'completed',
        rawOutput: ' M src/shared/acp-protocol/session-update-translator.ts',
      },
    ]),
  },
  desktop
);

export const ResumedConversation = story(
  selection('running', { generation: 2 }),
  {
    ...readyState,
    hasOlder: false,
    messages: projectAcpTranscriptUpdates([
      {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Initial review: the authorization boundary is protected.' },
      },
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'follow-up',
        title: 'Terminal',
        rawInput: { command: 'pnpm test' },
        status: 'pending',
      },
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'follow-up',
        status: 'completed',
        rawOutput: 'All regression tests passed.',
      },
      {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: 'Resumed review: the follow-up regression tests pass. Earlier findings remain available above.',
        },
      },
    ]),
  },
  desktop
);

export const CompletedDesktop = story(selection('completed'), readyState, desktop);
export const CompletedNarrow = story(selection('completed'), readyState, narrow);

// No failed-ready stories: a ready transcript doesn't show a failed status or
// result preview yet (only the tab icon and sub-agent list do), so such a story
// would look identical to CompletedDesktop. A failed sub-agent whose transcript
// is gone is covered by TranscriptUnavailable* below. See #2940.

export const EmptyDesktop = story(selection('running'), { kind: 'empty' }, desktop);
export const EmptyNarrow = story(selection('running'), { kind: 'empty' }, narrow);

export const LoadingDesktop = story(selection('starting'), { kind: 'loading' }, desktop);
export const LoadingNarrow = story(selection('starting'), { kind: 'loading' }, narrow);

const unavailableState: SubagentTranscriptState = {
  kind: 'unavailable',
  message: 'The provider no longer retains this sub-agent transcript.',
  onRetry: fn(),
};
const unavailableSelection = selection('failed', {
  resultPreview: 'The review stopped after the provider history became unavailable.',
});

export const TranscriptUnavailableDesktop = story(unavailableSelection, unavailableState, desktop);
export const TranscriptUnavailableNarrow = story(unavailableSelection, unavailableState, narrow);
