import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import type { ChatProvider } from '@/shared/chat-capabilities';
import { ProviderModelPicker } from './provider-model-picker';

const models = [
  { value: 'six-sol', label: '6 Sol' },
  { value: 'six-luna', label: '6 Luna' },
];
const providerOptions = {
  CODEX: { defaultModel: 'six-sol', models },
  CLAUDE: {
    defaultModel: 'sonnet',
    models: [
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'opus', label: 'Opus' },
    ],
  },
};
const meta = {
  title: 'Chat/Input/ProviderModelPicker',
  component: ProviderModelPicker,
  parameters: { layout: 'centered' },
  args: { provider: 'CODEX', model: 'six-sol', models, onModelChange: fn() },
} satisfies Meta<typeof ProviderModelPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const CurrentConversation: Story = {};
export const ClaudeConversation: Story = {
  args: { provider: 'CLAUDE', model: 'sonnet', models: providerOptions.CLAUDE.models },
};
export const ApplyingModelSelection: Story = {
  args: { model: 'six-luna', updating: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('status', { name: 'Applying model selection' })).toBeVisible();
    await expect(canvas.getByRole('button', { name: /6 Luna/ })).toHaveAttribute(
      'aria-busy',
      'true'
    );
  },
};
export const Dark: Story = { globals: { theme: 'dark' } };
export const Loading: Story = {
  args: { provider: null, model: undefined, models: [], loading: true },
};
export const Disconnected: Story = {
  args: {
    disabled: true,
    disabledReason: 'Model selection is unavailable while the session is disconnected or starting',
  },
};
export const Running: Story = {
  args: { disabled: true, disabledReason: 'Wait for the agent to stop before changing models' },
};
export const UnknownModel: Story = { args: { model: 'custom-provider-model' } };
export const CatalogLoading: Story = {
  args: { models: [], modelsLoading: true, onProviderChange: fn() },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button'));
    await expect(within(document.body).getByRole('status')).toHaveTextContent('Loading models…');
  },
};
const retryModels = fn();
export const CatalogFailed: Story = {
  args: {
    models: [],
    modelsError: 'Provider offline',
    onRetryModels: retryModels,
    onProviderChange: fn(),
  },
  beforeEach: () => {
    retryModels.mockClear();
  },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole('button'));
    const menu = within(document.body);
    await expect(await menu.findByRole('alert')).toHaveTextContent(
      "Couldn't load models. Provider offline"
    );
    await userEvent.click(menu.getByRole('menuitem', { name: 'Retry' }));
    await expect(retryModels).toHaveBeenCalledOnce();
  },
};
export const Narrow: Story = {
  decorators: [
    (Story) => (
      <div className="flex w-40 border rounded-md p-1">
        <Story />
      </div>
    ),
  ],
};
export const NewConversation: Story = {
  render: function NewConversationPicker() {
    const [provider, setProvider] = useState<ChatProvider>('CODEX');
    const [model, setModel] = useState('six-sol');
    return (
      <ProviderModelPicker
        provider={provider}
        model={model}
        models={providerOptions[provider].models}
        providerOptions={providerOptions}
        onModelChange={setModel}
        onProviderChange={(next, nextModel) => {
          setProvider(next);
          setModel(nextModel ?? providerOptions[next].defaultModel);
        }}
      />
    );
  },
};

export const DefaultsFailed: Story = {
  args: {
    provider: null,
    model: undefined,
    models: [],
    error: "Couldn't load chat defaults",
    onRetry: fn(),
  },
};

export const DefaultsFailedAtSessionLimit: Story = {
  ...DefaultsFailed,
  args: {
    ...DefaultsFailed.args,
    disabled: true,
    disabledReason: 'Maximum 3 sessions per workspace',
  },
};
