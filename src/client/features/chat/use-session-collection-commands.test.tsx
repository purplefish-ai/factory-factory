// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
import { useSessionCollectionCommands } from '@/client/features/chat/use-session-collection-commands';

const { mutate, mutateAsync } = vi.hoisted(() => ({ mutate: vi.fn(), mutateAsync: vi.fn() }));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({}),
    session: {
      createAndStartSession: { useMutation: () => ({ mutate, mutateAsync }) },
      deleteSession: { useMutation: () => ({ mutate: vi.fn() }) },
    },
  },
}));

const roots: Root[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => flushSync(() => root.unmount()));
  vi.clearAllMocks();
});

type HarnessSession = { name?: string | null; provider?: 'CLAUDE' | 'CODEX'; model?: string };

function Harness({
  workspaceId,
  sessions,
  workspaceProvider,
  onCommands,
}: {
  workspaceId: string | null;
  sessions: HarnessSession[] | undefined;
  workspaceProvider?: 'CLAUDE' | 'CODEX';
  onCommands: (commands: ReturnType<typeof useSessionCollectionCommands>) => void;
}) {
  onCommands(
    useSessionCollectionCommands({ workspaceId, sessions, workspaceProvider, onCreated: vi.fn() })
  );
  return null;
}

function renderCommands(
  workspaceId: string | null,
  sessions: HarnessSession[] | undefined,
  workspaceProvider?: 'CLAUDE' | 'CODEX'
) {
  let commands: ReturnType<typeof useSessionCollectionCommands> | undefined;
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  flushSync(() =>
    root.render(
      createElement(Harness, {
        workspaceId,
        sessions,
        workspaceProvider,
        onCommands: (value) => {
          commands = value;
        },
      })
    )
  );
  if (!commands) {
    throw new Error('Missing commands');
  }
  return commands;
}

const names = (values: Array<string | null>) => values.map((name) => ({ name }));

describe('useSessionCollectionCommands input policy', () => {
  it('does not create chats or quick actions without a workspace', async () => {
    const commands = renderCommands(null, []);
    commands.createChat();
    commands.createQuickAction('Review', 'Review prompt');
    await commands.createQuickActionAsync('Review', 'Review prompt');
    expect(mutate).not.toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it.each([
    { names: [], want: 'Chat 1' },
    { names: ['Chat 2', 'Chat 9', 'Chat 3'], want: 'Chat 10' },
    { names: [null, '', 'Review', 'Chat 0', 'Chat 99 extra', 'Chat -1'], want: 'Chat 1' },
  ])('numbers new chats from exact positive Chat N titles: $want', ({ names: titles, want }) => {
    renderCommands('workspace', names(titles)).createChat();
    expect(mutate).toHaveBeenCalledExactlyOnceWith(
      { workspaceId: 'workspace', workflow: 'followup', name: want, initialPrompt: '' },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    );
  });
});

it("starts chats and quick actions with the workspace's first provider and model", async () => {
  mutateAsync.mockResolvedValue({ id: 'created' });
  const commands = renderCommands('workspace', [
    { name: 'Chat 1', provider: 'CODEX', model: 'gpt-sol' },
    { name: 'Chat 2', provider: 'CLAUDE', model: 'opus' },
  ]);
  commands.createChat();
  await commands.createQuickActionAsync('Review', 'Review prompt');
  expect(mutate).toHaveBeenCalledWith(
    {
      workspaceId: 'workspace',
      workflow: 'followup',
      provider: 'CODEX',
      model: 'gpt-sol',
      name: 'Chat 3',
      initialPrompt: '',
    },
    expect.anything()
  );
  expect(mutateAsync).toHaveBeenCalledWith({
    workspaceId: 'workspace',
    workflow: 'followup',
    provider: 'CODEX',
    model: 'gpt-sol',
    name: 'Review',
    initialMessage: 'Review prompt',
    initialSubmissionId: expect.any(String),
    initialPrompt: '',
  });
});

it('does not launch chats or quick actions before sessions load', async () => {
  const commands = renderCommands('workspace', undefined);
  commands.createChat();
  commands.createQuickAction('Review', 'Review prompt');
  await commands.createQuickActionAsync('Review', 'Review prompt');
  expect(mutate).not.toHaveBeenCalled();
  expect(mutateAsync).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith('Sessions are still loading. Try again in a moment.');
});

it.each([
  { label: 'no sessions', sessions: [], want: {} },
  {
    label: 'a first session without a model',
    sessions: [{ provider: 'CLAUDE' as const }],
    want: { provider: 'CLAUDE' },
  },
  { label: 'a first session without a provider', sessions: [{ model: 'opus' }], want: {} },
])('leaves unknown launch fields to the server for $label', ({ sessions, want }) => {
  renderCommands('workspace', sessions).createChat();
  const input = mutate.mock.calls[0]?.[0];
  expect(input).toMatchObject(want);
  for (const key of ['provider', 'model'] as const) {
    if (!(key in want)) {
      expect(input).not.toHaveProperty(key);
    }
  }
  expect(input).not.toHaveProperty('reasoningEffort');
  expect(input).not.toHaveProperty('planModeEnabled');
});

it('passes an explicit account only for a human-created Codex chat, keeping quick actions on Auto', () => {
  const commands = renderCommands('workspace', [{ provider: 'CODEX', model: 'sol' }]);
  commands.createChat({ codexAccountId: 'work-account' });
  expect(mutate.mock.calls[0]?.[0]).toMatchObject({
    codexAccountId: 'work-account',
    provider: 'CODEX',
  });
  commands.createQuickAction('Review', 'Review this');
  expect(mutate.mock.calls[1]?.[0]).not.toHaveProperty('codexAccountId');
});
it('does not send a Codex account when creating a Claude chat', () => {
  renderCommands('workspace', [{ provider: 'CLAUDE' }]).createChat({
    codexAccountId: 'work-account',
  });
  expect(mutate.mock.calls[0]?.[0]).not.toHaveProperty('codexAccountId');
});

it('uses the workspace provider without inheriting an unowned legacy model, preserving the account choice', async () => {
  mutateAsync.mockResolvedValue({ id: 'created' });
  const commands = renderCommands('workspace', [{ provider: undefined, model: 'sonnet' }], 'CODEX');
  commands.createChat({ codexAccountId: 'work-account' });
  expect(mutate.mock.calls[0]?.[0]).toMatchObject({
    provider: 'CODEX',
    codexAccountId: 'work-account',
  });
  expect(mutate.mock.calls[0]?.[0]).not.toHaveProperty('model');

  commands.createQuickAction('Review', 'Review prompt');
  expect(mutate.mock.calls[1]?.[0]).toMatchObject({ provider: 'CODEX' });
  expect(mutate.mock.calls[1]?.[0]).not.toHaveProperty('model');
  await commands.createQuickActionAsync('Review', 'Review prompt');
  expect(mutateAsync.mock.calls[0]?.[0]).toMatchObject({ provider: 'CODEX' });
  expect(mutateAsync.mock.calls[0]?.[0]).not.toHaveProperty('model');
});

it('uses the explicit Claude account only when the new chat launches with Claude', () => {
  const commands = renderCommands('workspace', [{ provider: 'CLAUDE', model: 'sonnet' }]);
  commands.createChat({ claudeAccountId: 'claude-work' });
  expect(mutate.mock.calls[0]?.[0]).toMatchObject({
    provider: 'CLAUDE',
    claudeAccountId: 'claude-work',
  });
  commands.createQuickAction('Review', 'Review this');
  expect(mutate.mock.calls[1]?.[0]).not.toHaveProperty('claudeAccountId');
});

it('does not send a Claude account when creating a Codex chat', () => {
  renderCommands('workspace', [{ provider: 'CODEX', model: 'sol' }]).createChat({
    claudeAccountId: 'claude-work',
  });
  expect(mutate).toHaveBeenCalledOnce();
  expect(mutate.mock.calls[0]?.[0]).toMatchObject({ provider: 'CODEX' });
  expect(mutate.mock.calls[0]?.[0]).not.toHaveProperty('claudeAccountId');
});
