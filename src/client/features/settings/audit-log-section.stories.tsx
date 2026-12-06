import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { AuditLogView } from './audit-log-section';
import {
  failedStoryQuery,
  loadedStoryQuery,
  loadingStoryQuery,
  settingsSectionsMeta,
} from './settings-sections.story-fixtures';

const meta = { ...settingsSectionsMeta, title: 'Settings/AuditLog' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const SETTINGS = {
  enabled: true,
  bucket: 'acme-agent-audit',
  region: 'us-east-1',
  prefix: 'factory-factory',
  profile: 'audit',
  endpointUrl: '',
  kmsKeyId: '',
  awsCliPath: '',
  uploadIntervalSec: 30,
  installationId: 'installation-1',
};

const STATUS = {
  enabled: true,
  code: 'ok',
  message: null,
  fixCommand: null,
  identity: {
    account: '123456789012',
    arn: 'arn:aws:sts::123456789012:assumed-role/AuditWriter/jane@example.com',
    userId: 'AROA:jane@example.com',
  },
  queuedRecords: 0,
  spooledBytes: 0,
  droppedRecords: 0,
  lastSuccessAt: '2026-12-06T14:00:00.000Z',
  lastError: null,
  oldestUnsentAgeSec: null,
} as const;

const handlers = { onSave: fn(), onTest: fn() };

function view(overrides: Partial<Parameters<typeof AuditLogView>[0]> = {}) {
  return (
    <AuditLogView
      query={loadedStoryQuery({ settings: SETTINGS, locked: false })}
      status={STATUS}
      saving={false}
      testing={false}
      testResult={undefined}
      {...handlers}
      {...overrides}
    />
  );
}

export const Delivering: Story = { render: () => view() };

export const StaleLogin: Story = {
  render: () =>
    view({
      status: {
        ...STATUS,
        code: 'credentials_stale',
        message:
          'Your AWS login has expired, so audit records are not being delivered. Run `aws sso login --profile audit` and delivery resumes.',
        fixCommand: 'aws sso login --profile audit',
        identity: null,
        queuedRecords: 12,
        spooledBytes: 48_000,
        oldestUnsentAgeSec: 1800,
        lastError: 'Error loading SSO Token: Token for audit has expired',
      },
    }),
};

export const Off: Story = {
  render: () =>
    view({
      query: loadedStoryQuery({
        settings: { ...SETTINGS, enabled: false, bucket: '', region: '', prefix: '' },
        locked: false,
      }),
      status: { ...STATUS, enabled: false, code: 'off', identity: null },
    }),
};

export const Managed: Story = {
  render: () => view({ query: loadedStoryQuery({ settings: SETTINGS, locked: true }) }),
};

export const ConnectionTested: Story = {
  render: () =>
    view({
      testResult: {
        ok: true,
        identity: {
          account: '123456789012',
          arn: 'arn:aws:sts::123456789012:user/jane',
          userId: 'u',
        },
      },
    }),
};

export const Loading: Story = { render: () => view({ query: loadingStoryQuery() }) };

export const Failed: Story = {
  render: () => view({ query: failedStoryQuery("Couldn't load the audit log settings") }),
};

export const ConfirmsTurningOff: Story = {
  beforeEach: () => {
    handlers.onSave.mockClear();
  },
  render: () => view(),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('switch'));
    const dialog = await within(document.body).findByRole('alertdialog');
    await expect(dialog).toHaveTextContent('delete what has not been delivered');
    await expect(handlers.onSave).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Turn off' }));
    await expect(handlers.onSave).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false, bucket: 'acme-agent-audit' }),
      expect.any(Function)
    );
  },
};
