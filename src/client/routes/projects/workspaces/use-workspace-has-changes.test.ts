// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspaceHasChanges } from './use-workspace-has-changes';

const hasChangesUseQueryMock = vi.hoisted(() => vi.fn());
const workspaceHasChangesInvalidateMock = vi.hoisted(() => vi.fn());

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({
      workspace: { hasChanges: { invalidate: workspaceHasChangesInvalidateMock } },
    }),
    workspace: { hasChanges: { useQuery: hasChangesUseQueryMock } },
  },
}));

beforeEach(() => {
  hasChangesUseQueryMock.mockReturnValue({ data: false });
  workspaceHasChangesInvalidateMock.mockResolvedValue(undefined);
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

function HasChangesProbe({
  workspaceId = 'workspace-1',
  running,
  prState = 'NONE',
  hasHadSessions = true,
}: {
  workspaceId?: string;
  running: boolean;
  prState?: 'NONE' | 'OPEN';
  hasHadSessions?: boolean;
}) {
  useWorkspaceHasChanges(workspaceId, { hasHadSessions, prState }, running);
  return null;
}

describe('useWorkspaceHasChanges', () => {
  it.each([
    { prState: 'NONE', hasHadSessions: true, enabled: true },
    { prState: 'OPEN', hasHadSessions: true, enabled: false },
    { prState: 'NONE', hasHadSessions: false, enabled: false },
  ] as const)(
    'queries changes only for a workspace with sessions and no pull request: %j',
    ({ prState, hasHadSessions, enabled }) => {
      const root = createRoot(document.createElement('div'));
      flushSync(() => {
        root.render(createElement(HasChangesProbe, { running: false, prState, hasHadSessions }));
      });
      expect(hasChangesUseQueryMock).toHaveBeenLastCalledWith(
        { workspaceId: 'workspace-1' },
        { enabled }
      );
      root.unmount();
    }
  );

  it('invalidates hasChanges when a running session stops', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(createElement(HasChangesProbe, { running: true }));
    });
    expect(workspaceHasChangesInvalidateMock).not.toHaveBeenCalled();

    flushSync(() => {
      root.render(createElement(HasChangesProbe, { running: false }));
    });
    expect(workspaceHasChangesInvalidateMock).toHaveBeenCalledOnce();
    expect(workspaceHasChangesInvalidateMock).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
    });

    root.unmount();
  });

  it('does not invalidate for an initially stopped workspace', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(createElement(HasChangesProbe, { running: false }));
    });

    expect(workspaceHasChangesInvalidateMock).not.toHaveBeenCalled();
    root.unmount();
  });

  it('does not treat navigation to a stopped workspace as a session completion', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(createElement(HasChangesProbe, { workspaceId: 'workspace-1', running: true }));
    });
    flushSync(() => {
      root.render(createElement(HasChangesProbe, { workspaceId: 'workspace-2', running: false }));
    });

    expect(workspaceHasChangesInvalidateMock).not.toHaveBeenCalled();
    root.unmount();
  });

  it('does not invalidate when the workspace already has a pull request', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(createElement(HasChangesProbe, { running: true, prState: 'OPEN' }));
    });
    flushSync(() => {
      root.render(createElement(HasChangesProbe, { running: false, prState: 'OPEN' }));
    });

    expect(workspaceHasChangesInvalidateMock).not.toHaveBeenCalled();
    root.unmount();
  });
});
