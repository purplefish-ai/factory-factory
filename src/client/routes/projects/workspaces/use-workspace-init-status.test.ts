// @vitest-environment jsdom

import { act, createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSetupWarningDismissed, rememberSetupWarningDismissed } from './setup-warning-storage';
import { useWorkspaceInitStatus } from './use-workspace-init-status';

const getInitStatusUseQueryMock = vi.hoisted(() => vi.fn());
const workspaceGetInvalidateMock = vi.hoisted(() => vi.fn());

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({ workspace: { get: { invalidate: workspaceGetInvalidateMock } } }),
    workspace: { getInitStatus: { useQuery: getInitStatusUseQueryMock } },
  },
}));

afterEach(() => {
  document.body.innerHTML = '';
  localStorage.clear();
  vi.clearAllMocks();
});

type InitStatus = ReturnType<typeof useWorkspaceInitStatus>;
let latest: InitStatus | undefined;

function WorkspaceInitStatusProbe({
  workspaceId,
  observedStates,
}: {
  workspaceId: string;
  observedStates: Array<{ workspaceId: string; dismissed: boolean | null }>;
}) {
  latest = useWorkspaceInitStatus(workspaceId, undefined);
  observedStates.push({ workspaceId, dismissed: latest.setupWarningDismissed });
  return null;
}

const warningStatus = {
  status: 'READY',
  initErrorMessage: 'Setup failed',
  chatBanner: { showDismiss: true },
  hasWorktreePath: true,
};

describe('useWorkspaceInitStatus setup warning dismissal', () => {
  it('is unknown until the init status loads', () => {
    getInitStatusUseQueryMock.mockReturnValue({ data: undefined, isPending: true });
    const observedStates: Array<{ workspaceId: string; dismissed: boolean | null }> = [];
    const root = createRoot(document.createElement('div'));

    flushSync(() => {
      root.render(
        createElement(WorkspaceInitStatusProbe, { workspaceId: 'workspace-1', observedStates })
      );
    });

    expect(observedStates).toEqual([{ workspaceId: 'workspace-1', dismissed: null }]);
    root.unmount();
  });

  // The dismissal is read while rendering, so neither workspace ever renders
  // with the other's answer.
  it('reads each workspace’s remembered dismissal from its first render', () => {
    rememberSetupWarningDismissed('workspace-1', 'Setup failed');
    getInitStatusUseQueryMock.mockReturnValue({ data: warningStatus, isPending: false });
    const observedStates: Array<{ workspaceId: string; dismissed: boolean | null }> = [];
    const root = createRoot(document.createElement('div'));

    flushSync(() => {
      root.render(
        createElement(WorkspaceInitStatusProbe, { workspaceId: 'workspace-1', observedStates })
      );
    });
    flushSync(() => {
      root.render(
        createElement(WorkspaceInitStatusProbe, { workspaceId: 'workspace-2', observedStates })
      );
    });

    expect(observedStates).toEqual([
      { workspaceId: 'workspace-1', dismissed: true },
      { workspaceId: 'workspace-2', dismissed: false },
    ]);
    root.unmount();
  });

  it('remembers a dismissal and forgets it once the error resolves', () => {
    getInitStatusUseQueryMock.mockReturnValue({ data: warningStatus, isPending: false });
    const observedStates: Array<{ workspaceId: string; dismissed: boolean | null }> = [];
    const root = createRoot(document.createElement('div'));
    const render = () =>
      flushSync(() => {
        root.render(
          createElement(WorkspaceInitStatusProbe, { workspaceId: 'workspace-1', observedStates })
        );
      });

    render();
    expect(latest?.setupWarningDismissed).toBe(false);
    flushSync(() => latest?.dismissSetupWarning());
    expect(latest?.setupWarningDismissed).toBe(true);
    expect(isSetupWarningDismissed('workspace-1', 'Setup failed')).toBe(true);

    getInitStatusUseQueryMock.mockReturnValue({
      data: { ...warningStatus, initErrorMessage: null, chatBanner: null },
      isPending: false,
    });
    render();
    expect(latest?.setupWarningDismissed).toBe(false);
    expect(isSetupWarningDismissed('workspace-1', 'Setup failed')).toBe(false);

    // The same error returning shows again.
    getInitStatusUseQueryMock.mockReturnValue({ data: warningStatus, isPending: false });
    render();
    expect(latest?.setupWarningDismissed).toBe(false);
    root.unmount();
  });

  it('does not read a remembered dismissal for a warning that cannot be dismissed', () => {
    rememberSetupWarningDismissed('workspace-1', 'Setup failed');
    getInitStatusUseQueryMock.mockReturnValue({
      data: { ...warningStatus, chatBanner: { showDismiss: false } },
      isPending: false,
    });
    const observedStates: Array<{ workspaceId: string; dismissed: boolean | null }> = [];
    const root = createRoot(document.createElement('div'));

    flushSync(() => {
      root.render(
        createElement(WorkspaceInitStatusProbe, { workspaceId: 'workspace-1', observedStates })
      );
    });

    expect(observedStates.at(-1)?.dismissed).toBe(false);
    root.unmount();
  });
});

let observed: InitStatus['workspaceInitStatus'];
function RetryStatusProbe({ id }: { id: string }) {
  observed = useWorkspaceInitStatus(id, undefined).workspaceInitStatus;
  return null;
}

it('polls blocked event authority at READY/FAILED and fails closed on refetch error or workspace switch', () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  const status = {
    status: 'READY',
    hasWorktreePath: true,
    initErrorMessage: 'Setup failed',
    retryAvailability: { status: 'AVAILABLE' },
  };
  getInitStatusUseQueryMock.mockReturnValue({ data: status, isPending: false, isError: false });
  flushSync(() => root.render(createElement(RetryStatusProbe, { id: 'one' })));
  expect(observed?.retryAvailability.status).toBe('AVAILABLE');
  const interval = getInitStatusUseQueryMock.mock.lastCall?.[1].refetchInterval;
  expect(interval({ state: { status: 'error', data: status } })).toBe(1000);
  expect(interval({ state: { data: { status: 'READY' } } })).toBe(1000);
  for (const currentStatus of ['READY', 'FAILED']) {
    expect(
      interval({
        state: {
          data: {
            status: currentStatus,
            retryAvailability: { status: 'BLOCKED', reason: 'INITIAL_ACTIVE' },
          },
        },
      })
    ).toBe(1000);
    expect(
      interval({
        state: { data: { status: currentStatus, retryAvailability: { status: 'AVAILABLE' } } },
      })
    ).toBe(false);
  }
  getInitStatusUseQueryMock.mockReturnValue({ data: status, isPending: false, isError: true });
  flushSync(() => root.render(createElement(RetryStatusProbe, { id: 'one' })));
  expect(observed?.retryAvailability).toMatchObject({
    status: 'BLOCKED',
    reason: 'AUTHORITY_UNAVAILABLE',
  });
  getInitStatusUseQueryMock.mockReturnValue({ data: undefined, isPending: true });
  flushSync(() => root.render(createElement(RetryStatusProbe, { id: 'two' })));
  expect(observed).toBeUndefined();
  expect(getInitStatusUseQueryMock.mock.lastCall?.[0]).toEqual({ id: 'two' });
  root.unmount();
});

let renders = 0;
function Probe() {
  if (++renders > 8) {
    throw new Error('Retry availability render loop');
  }
  observed = useWorkspaceInitStatus('error-workspace', undefined).workspaceInitStatus;
  return null;
}
it('settles warning hydration on cached data plus refetch error without a render loop', async () => {
  const status = {
    status: 'READY',
    hasWorktreePath: true,
    initErrorMessage: 'Setup failed',
    chatBanner: { showDismiss: true },
    retryAvailability: { status: 'AVAILABLE' },
  };
  getInitStatusUseQueryMock.mockReturnValue({ data: status, isPending: false, isError: true });
  const root = createRoot(document.createElement('div'));
  renders = 0;
  try {
    await act(async () => root.render(createElement(Probe)));
    expect(observed?.retryAvailability).toMatchObject({
      status: 'BLOCKED',
      reason: 'AUTHORITY_UNAVAILABLE',
    });
    expect(renders).toBeLessThan(4);
  } finally {
    await act(async () => root.unmount());
  }
});
