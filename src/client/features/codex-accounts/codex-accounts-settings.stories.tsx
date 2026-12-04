import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, within } from 'storybook/test';
import type { CodexAccountSummary, CodexLoginState } from '@/shared/codex-accounts';
import { CodexAccountLoginDialog } from './codex-account-login-dialog';
import { CodexAccountsView } from './codex-accounts-settings';

const example = (id: string, label: string, percent: number): CodexAccountSummary => ({
  id,
  label,
  kind: id === 'native' ? 'NATIVE_DEFAULT' : 'MANAGED',
  enabled: true,
  authenticated: true,
  email: `${label.toLowerCase().replaceAll(' ', '-')}@example.com`,
  planType: 'Plus',
  usage: {
    provider: 'CODEX',
    status: 'available',
    updatedAt: '2026-10-29T12:00:00Z',
    windows: [
      { id: 'short', label: '5-hour limit', usedPercent: percent, resetsAt: 1_793_332_800 },
      {
        id: 'weekly',
        label: 'Weekly limit',
        usedPercent: Math.min(100, percent + 12),
        resetsAt: 1_793_764_800,
      },
    ],
  },
});
function Preview({
  many = false,
  single = false,
  unavailable = false,
}: {
  many?: boolean;
  single?: boolean;
  unavailable?: boolean;
}) {
  const [accounts, setAccounts] = useState(() =>
    single
      ? [example('native', 'Native Codex', 24)]
      : many
        ? Array.from({ length: 7 }, (_, i) => example(String(i), `Account ${i + 1}`, i * 14))
        : [
            example('native', 'Personal', 94),
            { ...example('work', 'Work', 31), enabled: false },
            {
              ...example('unverified', 'New account', 0),
              authenticated: false,
              email: null,
              usage: {
                provider: 'CODEX' as const,
                status: 'unavailable' as const,
                updatedAt: '2026-10-29T12:00:00Z',
                windows: [],
                message: 'Sign in to read plan limits.',
              },
            },
          ]
  );
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState<CodexLoginState>();
  return (
    <div className="w-full max-w-2xl">
      <CodexAccountsView
        accounts={unavailable ? undefined : accounts}
        error={
          unavailable
            ? 'Account management is available only from a trusted local connection.'
            : undefined
        }
        onAdd={() => {
          setLogin(undefined);
          setOpen(true);
        }}
        onLogin={(accountId) => {
          setLogin({
            accountId,
            status: 'pending',
            authorizationUrl: 'https://auth.openai.com/example',
          });
          setOpen(true);
        }}
        onUpdate={(id, enabled) =>
          setAccounts((accounts) =>
            accounts.map((account) => (account.id === id ? { ...account, enabled } : account))
          )
        }
      />
      <CodexAccountLoginDialog
        open={open}
        login={login}
        onOpenChange={setOpen}
        onCancel={() => setOpen(false)}
        onSubmit={() => setOpen(false)}
      />
    </div>
  );
}
const meta = {
  title: 'Settings/CodexAccountsSettings',
  component: Preview,
  parameters: { layout: 'padded' },
} satisfies Meta<typeof Preview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const MultipleAccounts: Story = {};
export const SingleNativeAccount: Story = { args: { single: true } };
export const ManyAccounts: Story = { args: { many: true } };
export const RemoteConnection: Story = { args: { unavailable: true } };
export const Dark: Story = { globals: { theme: 'dark' } };
export const PendingLogin: Story = {
  render: () => (
    <CodexAccountLoginDialog
      open
      onOpenChange={() => undefined}
      onCancel={() => undefined}
      onSubmit={() => undefined}
      login={{
        accountId: 'work',
        status: 'pending',
        authorizationUrl: 'https://auth.openai.com/example',
      }}
    />
  ),
};
export const CompletedLogin: Story = {
  render: () => (
    <CodexAccountLoginDialog
      open
      onOpenChange={() => undefined}
      onCancel={() => undefined}
      onSubmit={() => undefined}
      login={{ accountId: 'work', status: 'completed' }}
    />
  ),
};
export const FailedLogin: Story = {
  render: () => (
    <CodexAccountLoginDialog
      open
      onOpenChange={() => undefined}
      onCancel={() => undefined}
      onSubmit={() => undefined}
      login={{
        accountId: 'work',
        status: 'failed',
        message: 'The login expired. Start sign-in again from your account list.',
      }}
    />
  ),
};

export const NativeNeedsLogin: Story = {
  render: () => (
    <div className="w-full max-w-2xl">
      <CodexAccountsView
        accounts={[
          {
            ...example('native', 'Native Codex', 0),
            authenticated: false,
            email: null,
            usage: {
              provider: 'CODEX',
              status: 'unavailable',
              updatedAt: '2026-10-29T12:00:00Z',
              windows: [],
              message: 'Sign in to read plan limits.',
            },
          },
        ]}
        onAdd={() => undefined}
        onLogin={() => undefined}
        onUpdate={() => undefined}
      />
    </div>
  ),
};

/** Saving one account's Auto setting: every control waits, the saving row shows a spinner. */
export const SavingAutoSetting: Story = {
  render: () => (
    <div className="w-full max-w-2xl">
      <CodexAccountsView
        accounts={[example('native', 'Personal', 40), example('work', 'Work', 12)]}
        busy
        updatingId="work"
        onAdd={() => undefined}
        onLogin={() => undefined}
        onUpdate={() => undefined}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('switch', { name: 'Use Work for Auto' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    await expect(canvas.getByRole('switch', { name: 'Use Personal for Auto' })).not.toHaveAttribute(
      'aria-busy'
    );
  },
};

/** Starting sign-in for one managed account shows the spinner on that row only. */
export const StartingSignIn: Story = {
  render: () => (
    <div className="w-full max-w-2xl">
      <CodexAccountsView
        accounts={[example('work', 'Work', 12), example('team', 'Team', 30)]}
        busy
        signingInId="team"
        onAdd={() => undefined}
        onLogin={() => undefined}
        onUpdate={() => undefined}
      />
    </div>
  ),
  play: async ({ canvasElement }) => {
    const buttons = within(canvasElement).getAllByRole('button', { name: 'Sign in again' });
    await expect(buttons.map((button) => button.getAttribute('aria-busy'))).toEqual([null, 'true']);
  },
};

export const StartingLogin: Story = {
  render: () => (
    <CodexAccountLoginDialog
      open
      busy
      onOpenChange={() => undefined}
      onCancel={() => undefined}
      onSubmit={() => undefined}
    />
  ),
  play: async () => {
    const submit = await within(document.body).findByRole('button', { name: 'Starting login…' });
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute('aria-busy', 'true');
  },
};
