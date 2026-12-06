import type { Meta, StoryObj } from '@storybook/react';
import { MemoryRouter } from 'react-router';
import type { ToolAuditStatus } from '@/shared/tool-audit';
import { ToolAuditBannerContent } from './tool-audit-banner';

const meta = {
  title: 'Shell/ToolAuditBanner',
  component: ToolAuditBannerContent,
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
} satisfies Meta<typeof ToolAuditBannerContent>;
export default meta;
type Story = StoryObj<typeof meta>;

const base: ToolAuditStatus = {
  enabled: true,
  code: 'credentials_stale',
  message:
    'Your AWS login has expired, so audit records are not being delivered. Run `aws sso login --profile audit` and delivery resumes.',
  fixCommand: 'aws sso login --profile audit',
  identity: null,
  queuedRecords: 12,
  spooledBytes: 48_000,
  droppedRecords: 0,
  lastSuccessAt: null,
  lastError: null,
  oldestUnsentAgeSec: 600,
};

export const StaleLogin: Story = { args: { status: base } };

export const QueueFull: Story = {
  args: {
    status: {
      ...base,
      code: 'spool_full',
      message:
        'The local audit spool on disk is full and records are being lost. Restore delivery now.',
      fixCommand: null,
      droppedRecords: 40,
    },
  },
};

export const Healthy: Story = { args: { status: { ...base, code: 'ok', message: null } } };
