// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolAuditStatus } from '@/shared/tool-audit';
import { AuditLogView } from './audit-log-section';
import type { ToolAuditConfig } from './use-tool-audit';

const saved = {
  enabled: false,
  bucket: 'audit-bucket',
  region: 'us-east-1',
  prefix: '',
  profile: '',
  endpointUrl: '',
  kmsKeyId: '',
  awsCliPath: '',
  uploadIntervalSec: 30,
  installationId: 'i',
};

const off: ToolAuditStatus = {
  enabled: false,
  code: 'off',
  message: null,
  fixCommand: null,
  identity: null,
  queuedRecords: 0,
  spooledBytes: 0,
  droppedRecords: 0,
  lastSuccessAt: null,
  lastError: null,
  oldestUnsentAgeSec: null,
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const onSave = vi.fn();
const onTest = vi.fn();

function render(
  config: Partial<ToolAuditConfig['settings']> = {},
  extra: { locked?: boolean; status?: ToolAuditStatus; testResult?: never } = {}
) {
  const data: ToolAuditConfig = {
    settings: { ...saved, ...config },
    locked: extra.locked ?? false,
  };
  act(() =>
    root.render(
      <AuditLogView
        query={{ data, error: null, isFetching: false, refetch: vi.fn() } as never}
        status={extra.status ?? off}
        saving={false}
        onSave={onSave}
        testing={false}
        testResult={extra.testResult}
        onTest={onTest}
      />
    )
  );
}

const button = (label: string) =>
  [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

function type(id: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`#${id}`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

it('turns the log on from the saved destination, without a confirmation', () => {
  render();
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
  expect(onSave).toHaveBeenCalledWith({
    ...{ ...saved, installationId: undefined },
    enabled: true,
  });
});

it('cannot be turned on before a bucket and region are saved', () => {
  render({ bucket: '', region: '' });
  expect(container.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
  expect(container.textContent).toContain('Save a bucket and region below first.');
});

it('asks before turning the log off, and saves only after confirming', () => {
  render({ enabled: true });
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
  expect(onSave).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain('Turn off the audit log?');
  act(() => button('Turn off')?.click());
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({ enabled: false, bucket: 'audit-bucket' }),
    expect.any(Function)
  );
});

it('keeps the confirmation open while the save is pending, and closes it when it succeeds', () => {
  render({ enabled: true });
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
  act(() => button('Turn off')?.click());
  expect(document.body.textContent).toContain('Turn off the audit log?');
  const done = onSave.mock.calls[0]?.[1] as () => void;
  act(() => done());
  expect(document.body.textContent).not.toContain('Turn off the audit log?');
});

it('replaces the draft when the saved settings change underneath it', () => {
  render();
  expect(container.querySelector<HTMLInputElement>('#audit-bucket')?.value).toBe('audit-bucket');
  render({ bucket: 'changed-elsewhere' });
  expect(container.querySelector<HTMLInputElement>('#audit-bucket')?.value).toBe(
    'changed-elsewhere'
  );
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(true);
});

it('keeps unsaved edits while the saved settings stay the same', () => {
  render();
  type('audit-prefix', 'mine');
  render();
  expect(container.querySelector<HTMLInputElement>('#audit-prefix')?.value).toBe('mine');
});

it('lets the interval field be emptied and retyped, and will not save it empty', () => {
  render();
  type('audit-uploadIntervalSec', '');
  expect(container.querySelector<HTMLInputElement>('#audit-uploadIntervalSec')?.value).toBe('');
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(true);
  type('audit-uploadIntervalSec', '90');
  act(() => button('Save destination')?.click());
  expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ uploadIntervalSec: 90 }));
});

it('will not save an upload interval outside 10 to 300 seconds', () => {
  render();
  type('audit-uploadIntervalSec', '5');
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(true);
  expect(container.textContent).toContain('10 to 300 seconds');
  type('audit-uploadIntervalSec', '60');
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(false);
});

it('keeps cancelled turning-off from saving', () => {
  render({ enabled: true });
  act(() => container.querySelector<HTMLButtonElement>('[role="switch"]')?.click());
  act(() => button('Cancel')?.click());
  expect(onSave).not.toHaveBeenCalled();
});

it('saves an edited destination with the current enabled state, and only when it changed', () => {
  render({ enabled: true });
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(true);
  type('audit-bucket', 'other-bucket');
  act(() => button('Save destination')?.click());
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({ enabled: true, bucket: 'other-bucket' })
  );
});

it('asks to save before testing an edited destination', () => {
  render();
  type('audit-prefix', 'sec');
  expect((button('Test connection') as HTMLButtonElement).disabled).toBe(true);
  expect(container.textContent).toContain('Save before testing.');
});

it('tests the saved destination', () => {
  render();
  act(() => button('Test connection')?.click());
  expect(onTest).toHaveBeenCalledOnce();
});

it('is read-only on a managed installation', () => {
  render({ enabled: true }, { locked: true });
  expect(container.textContent).toContain('This installation manages the audit log');
  expect(container.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled).toBe(true);
  expect(container.querySelector<HTMLInputElement>('#audit-bucket')?.disabled).toBe(true);
  expect((button('Save destination') as HTMLButtonElement).disabled).toBe(true);
});

it('shows a stale login with its command, and the signed-in account', () => {
  render(
    { enabled: true },
    {
      status: {
        ...off,
        enabled: true,
        code: 'credentials_stale',
        message: 'Your AWS login has expired. Run `aws sso login --profile prod`.',
        fixCommand: 'aws sso login --profile prod',
        queuedRecords: 3,
      },
    }
  );
  const status = container.querySelector('[data-testid="audit-log-status"]');
  expect(status?.getAttribute('data-code')).toBe('credentials_stale');
  expect(status?.textContent).toContain('aws sso login --profile prod');
  expect(button('Copy command')).toBeDefined();
});

it('does not require an identity to report a connection to a store that has none', () => {
  const data: ToolAuditConfig = { settings: saved, locked: false };
  act(() =>
    root.render(
      <AuditLogView
        query={{ data, error: null, isFetching: false, refetch: vi.fn() } as never}
        status={off}
        saving={false}
        onSave={onSave}
        testing={false}
        testResult={{ ok: true, identity: null }}
        onTest={onTest}
      />
    )
  );
  expect(container.querySelector('[data-testid="audit-log-test-result"]')?.textContent).toBe(
    'Connected. A test object was written.'
  );
});

it('shows who is signed in while delivering', () => {
  render(
    { enabled: true },
    {
      status: {
        ...off,
        enabled: true,
        code: 'ok',
        identity: {
          account: '123456789012',
          arn: 'arn:aws:sts::1:assumed-role/R/jane@example.com',
          userId: 'u',
        },
      },
    }
  );
  expect(container.textContent).toContain('jane@example.com');
  expect(container.textContent).toContain('123456789012');
});

it('says what is and is not recorded', () => {
  render();
  expect(container.textContent).toContain('Tool output is never stored');
  expect(container.textContent).toContain('Object Lock');
});
