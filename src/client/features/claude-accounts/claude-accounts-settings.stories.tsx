import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, screen } from 'storybook/test';
import {
  NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
  type ClaudeAccountSummary,
} from '@/shared/claude-accounts';
import { ClaudeAccountsView } from './claude-accounts-view';

const native: ClaudeAccountSummary = {
  id: NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
  label: 'Native default',
  kind: 'NATIVE_DEFAULT',
  enabled: false,
  authenticated: false,
  email: null,
  usage: {
    provider: 'CLAUDE',
    status: 'unavailable',
    updatedAt: '2026-12-07T12:00:00Z',
    windows: [],
  },
};

function Preview({ unavailable = false }: { unavailable?: boolean }) {
  const [accounts, setAccounts] = useState<ClaudeAccountSummary[]>([
    native,
    {
      ...native,
      id: 'work',
      kind: 'MANAGED',
      label: 'Work',
      enabled: true,
      authenticated: true,
      email: 'work@example.test',
      usage: {
        ...native.usage,
        status: 'available',
        windows: [
          { id: 'five_hour', label: '5-hour window', usedPercent: 23, resetsAt: 1_797_934_800 },
        ],
      },
    },
  ]);
  return (
    <div className="w-full max-w-2xl">
      <ClaudeAccountsView
        accounts={unavailable ? undefined : accounts}
        error={unavailable ? 'Manage profiles from a trusted local connection.' : undefined}
        onRegister={async ({ label }) => {
          const id = crypto.randomUUID();
          setAccounts((previous) => [
            ...previous,
            { ...native, id, label, kind: 'MANAGED', enabled: true, authenticated: true },
          ]);
          return true;
        }}
        onUpdate={async ({ id, ...patch }) => {
          setAccounts((previous) =>
            previous.map((account) => (account.id === id ? { ...account, ...patch } : account))
          );
          return true;
        }}
        onRefresh={() => undefined}
      />
    </div>
  );
}

const meta = {
  title: 'Settings/ClaudeAccountsSettings',
  component: Preview,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MultipleProfiles: Story = {};
export const RemoteConnection: Story = { args: { unavailable: true } };
export const RegistrationDialog: Story = {
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'Add Claude profile' }));
    await expect(screen.getByRole('dialog')).toBeVisible();
    await expect(screen.getByRole('textbox', { name: 'Config directory' })).toBeVisible();
  },
};
