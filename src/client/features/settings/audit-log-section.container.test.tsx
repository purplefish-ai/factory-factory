// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuditLogSection } from './audit-log-section';

const settings = {
  enabled: true,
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

const mocks = vi.hoisted(() => ({
  config: { current: undefined as unknown },
  testMutate: vi.fn(),
  testReset: vi.fn(),
  testData: { current: undefined as unknown },
  updateMutate: vi.fn(),
}));

vi.mock('@/client/data/tool-audit-queries', () => ({
  useToolAuditStatus: () => ({ data: undefined }),
}));
vi.mock('./use-tool-audit', () => ({
  useToolAuditConfig: () => ({
    data: mocks.config.current,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
  useUpdateToolAudit: () => ({ mutate: mocks.updateMutate, isPending: false }),
  useTestToolAuditConnection: () => ({
    mutate: mocks.testMutate,
    reset: mocks.testReset,
    isPending: false,
    data: mocks.testData.current,
  }),
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  mocks.config.current = { settings, locked: false };
  mocks.testData.current = undefined;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

it('shows a connection test only while the settings it ran against are still the saved ones', () => {
  act(() => root.render(<AuditLogSection />));
  act(() => button('Test connection')?.click());
  // The test succeeds: the container records which settings it was for.
  const options = mocks.testMutate.mock.calls[0]?.[1] as { onSuccess: () => void } | undefined;
  const onSuccess = options?.onSuccess ?? (() => undefined);
  mocks.testData.current = { ok: true, identity: { account: '1', arn: 'arn:x', userId: 'u' } };
  act(() => onSuccess());
  expect(container.querySelector('[data-testid="audit-log-test-result"]')?.textContent).toContain(
    'arn:x'
  );
  // The saved bucket changes (here, from another tab): the old result no longer applies.
  mocks.config.current = { settings: { ...settings, bucket: 'other-bucket' }, locked: false };
  act(() => root.render(<AuditLogSection />));
  expect(container.querySelector('[data-testid="audit-log-test-result"]')).toBeNull();
});

it('clears the previous test result when a save starts', () => {
  act(() => root.render(<AuditLogSection />));
  const input = container.querySelector<HTMLInputElement>('#audit-prefix');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'p');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  act(() => button('Save destination')?.click());
  expect(mocks.testReset).toHaveBeenCalled();
  expect(mocks.updateMutate).toHaveBeenCalledWith(
    expect.objectContaining({ prefix: 'p', enabled: true }),
    expect.anything()
  );
});
