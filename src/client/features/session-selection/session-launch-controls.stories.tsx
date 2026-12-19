import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, within } from 'storybook/test';
import type { ChatProvider } from '@/shared/chat-capabilities';
import { SessionLaunchControls } from './session-launch-controls';

interface Draft {
  model: string;
  effort: string | null;
  plan: boolean;
  access: string;
}
interface PreviewProps {
  state?: 'ready' | 'loading' | 'error' | 'invalid' | 'unsupported';
  longLabels?: boolean;
  planEnabled?: boolean;
  fullAccess?: boolean;
  unavailableAccess?: boolean;
  multipleAccounts?: boolean;
  startingProvider?: ChatProvider;
}
function LaunchControlsPreview({
  state = 'ready',
  longLabels = false,
  planEnabled = false,
  fullAccess = false,
  unavailableAccess = false,
  multipleAccounts = false,
  startingProvider = 'CODEX',
}: PreviewProps) {
  const unavailableEffort = longLabels
    ? 'Maximum advertised thinking level no longer supported'
    : 'ultra';
  const [codexAccountId, setCodexAccountId] = useState<string>();
  const [provider, setProvider] = useState<ChatProvider>(startingProvider);
  const [drafts, setDrafts] = useState<Record<ChatProvider, Draft>>({
    CODEX: {
      model: state === 'invalid' ? 'luna' : 'gpt-6.3-astra',
      effort: state === 'invalid' ? unavailableEffort : 'high',
      access: getInitialAccess(unavailableAccess, fullAccess),
      plan: planEnabled || state === 'unsupported',
    },
    CLAUDE: { model: 'sonnet', effort: null, plan: false, access: 'default' },
  });
  const draft = drafts[provider];
  const update = (patch: Partial<Draft>) =>
    setDrafts((current) => ({ ...current, [provider]: { ...current[provider], ...patch } }));
  const modelLabel = longLabels
    ? 'GPT-6.1 Terra Codex — extended context and reasoning'
    : 'GPT-6.3-Astra';
  const providerOptions = {
    CLAUDE: {
      defaultModel: 'sonnet',
      models: [
        { value: 'sonnet', label: 'Sonnet' },
        { value: 'opus', label: 'Opus' },
      ],
    },
    CODEX: {
      defaultModel: 'gpt-6.3-astra',
      models: [
        { value: 'gpt-6.3-astra', label: modelLabel },
        { value: 'luna', label: '6 Luna' },
      ],
    },
  };
  const values =
    provider === 'CLAUDE'
      ? ['default', 'low', 'medium', 'high', 'xhigh', 'max']
      : draft.model === 'luna'
        ? ['low', 'medium', 'high', 'xhigh', 'max']
        : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const options =
    state === 'unsupported'
      ? []
      : values.map((value) => ({
          value,
          label: value === 'high' && longLabels ? 'Maximum advertised thinking level' : value,
        }));
  const invalid = state === 'invalid' && draft.effort === unavailableEffort;
  return (
    <div className="w-[min(40rem,calc(100vw-2rem))] rounded-lg border p-2">
      <SessionLaunchControls
        provider={provider}
        model={draft.model}
        account={
          multipleAccounts
            ? {
                accounts: [
                  { id: 'personal', label: 'Personal', authenticated: true, enabled: true },
                  { id: 'work', label: 'Work account', authenticated: true, enabled: true },
                ],
                value: codexAccountId,
                onChange: setCodexAccountId,
              }
            : undefined
        }
        models={providerOptions[provider].models}
        providerOptions={providerOptions}
        onProviderChange={(next, model) => {
          setProvider(next);
          setDrafts((current) => ({
            ...current,
            [next]: { ...current[next], model: model ?? providerOptions[next].defaultModel },
          }));
        }}
        onModelChange={(model) => update({ model })}
        reasoning={{
          value: draft.effort,
          options,
          defaultValue: provider === 'CLAUDE' ? 'default' : 'low',
          loading: state === 'loading',
          error: state === 'error' ? "Couldn't load thinking and planning options" : undefined,
          invalid,
          onChange: (effort) => update({ effort }),
          onRetry: () => undefined,
        }}
        accessMode={{
          value: draft.access,
          options: getPreviewAccessOptions(provider, state),
          loading: state === 'loading',
          invalid: draft.access === 'retired-mode',
          onChange: (access) => update({ access }),
        }}
        planMode={{
          enabled: draft.plan,
          supported: state !== 'unsupported',
          loading: state === 'loading',
          error: state === 'error' ? "Couldn't load thinking and planning options" : undefined,
          onChange: (plan) => update({ plan }),
        }}
      />
    </div>
  );
}
const meta = {
  title: 'Chat/Input/SessionLaunchControls',
  component: LaunchControlsPreview,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof LaunchControlsPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Interactive: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('button', { name: 'Provider and model: Codex · 6.3-Astra' })
    ).toBeVisible();
    await expect(canvas.getByRole('button', { name: 'Thinking level: High' })).toBeVisible();
  },
};
export const Planning: Story = {
  name: 'Planning toggle enabled',
  args: { planEnabled: true },
};
export const Dark: Story = { globals: { theme: 'dark' } };
export const Loading: Story = { args: { state: 'loading' } };
export const FailedDiscovery: Story = { args: { state: 'error' } };
export const UnsupportedSelection: Story = { args: { state: 'invalid' } };
export const LongUnsupportedSelection: Story = {
  args: { state: 'invalid', longLabels: true },
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};
export const UnsupportedPlan: Story = { args: { state: 'unsupported' } };
export const LongLabels: Story = { args: { longLabels: true } };
export const Narrow: Story = {
  ...LongLabels,
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};

export const FullAccess: Story = { args: { fullAccess: true } };

export const UnavailableAccess: Story = { args: { unavailableAccess: true } };

function getInitialAccess(unavailable: boolean, fullAccess: boolean) {
  if (unavailable) {
    return 'retired-mode';
  }
  return fullAccess ? 'agent-full-access' : 'workspace-write';
}

function getPreviewAccessOptions(provider: ChatProvider, state: PreviewProps['state']) {
  if (state === 'error' || state === 'loading') {
    return [];
  }
  return provider === 'CODEX'
    ? [
        {
          value: 'read-only',
          label: 'Read only',
          description: 'Read files without making changes.',
        },
        { value: 'workspace-write', label: 'Workspace write' },
        { value: 'agent', label: 'Auto review' },
        {
          value: 'agent-full-access',
          label: 'Full access',
          description: 'Run commands with unrestricted access.',
        },
      ]
    : [
        { value: 'default', label: 'Default' },
        { value: 'acceptEdits', label: 'Accept edits' },
        { value: 'auto', label: 'Auto' },
        { value: 'bypassPermissions', label: 'Bypass permissions' },
      ];
}
export const MultipleCodexAccounts: Story = { args: { multipleAccounts: true } };

export const ClaudeAccounts: Story = {
  args: { multipleAccounts: true, startingProvider: 'CLAUDE' },
};
