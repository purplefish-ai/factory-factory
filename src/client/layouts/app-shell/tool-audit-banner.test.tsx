// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { ToolAuditStatus } from '@/shared/tool-audit';
import { ToolAuditBannerContent } from './tool-audit-banner';

const base: ToolAuditStatus = {
  enabled: true,
  code: 'ok',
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

function render(status: ToolAuditStatus, stale = false) {
  act(() =>
    root.render(
      <MemoryRouter>
        <ToolAuditBannerContent status={status} stale={stale} />
      </MemoryRouter>
    )
  );
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const banner = () => container.querySelector('[data-testid="tool-audit-banner"]');

it.each([
  ['off', { ...base, enabled: false, code: 'off' as const }],
  ['healthy', base],
  ['starting', { ...base, code: 'starting' as const }],
  [
    'unhealthy but off',
    { ...base, enabled: false, code: 'credentials_stale' as const, message: 'x' },
  ],
])('shows nothing when %s', (_name, status) => {
  render(status);
  expect(banner()).toBeNull();
});

it('warns with the fix and the waiting records when the login is stale', () => {
  render({
    ...base,
    code: 'credentials_stale',
    message: 'Your AWS login has expired. Run `aws sso login`.',
    fixCommand: 'aws sso login',
    queuedRecords: 2,
  });
  expect(banner()?.getAttribute('data-code')).toBe('credentials_stale');
  expect(banner()?.textContent).toContain('Your AWS login has expired');
  expect(banner()?.textContent).toContain('Records are waiting on this computer.');
  expect(
    [...container.querySelectorAll('button')].some((b) => b.textContent?.includes('Copy command'))
  ).toBe(true);
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/admin/audit');
});

it('cannot be dismissed', () => {
  render({ ...base, code: 'spool_full', message: 'The local audit spool is full.' });
  expect(container.querySelector('[aria-label*="ismiss"]')).toBeNull();
  expect(
    [...container.querySelectorAll('button')].some((b) =>
      /dismiss|close/i.test(b.textContent ?? '')
    )
  ).toBe(false);
});

it('warns that a log that was on may be failing when its status could not be refreshed', () => {
  render(base, true);
  expect(banner()?.getAttribute('data-code')).toBe('stale');
  expect(banner()?.textContent).toContain('could not be refreshed');
});

it('says nothing about a failed refresh when the log is off', () => {
  render({ ...base, enabled: false, code: 'off' }, true);
  expect(banner()).toBeNull();
});
