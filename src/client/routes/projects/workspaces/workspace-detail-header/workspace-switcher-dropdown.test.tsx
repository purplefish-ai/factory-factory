// @vitest-environment jsdom

import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import type { SessionSummary } from '@/shared/session-runtime';
import type { WorkspaceStatusReason } from '@/shared/workspace-status-reason';
import { WorkspaceSwitcherDropdown } from './workspace-switcher-dropdown';

const queryState = vi.hoisted(() => ({
  workspaces: [] as {
    id: string;
    name: string;
    createdAt: string;
    kanbanColumn: 'WAITING' | 'WORKING' | 'DONE';
    pendingRequestType: string | null;
    statusReason?: WorkspaceStatusReason;
    sessionSummaries?: Pick<
      SessionSummary,
      'sessionId' | 'pendingTarget' | 'pendingRequestType' | 'inferredAction'
    >[];
  }[],
}));

vi.mock('@phosphor-icons/react/dist/csr/CaretUpDown', () => ({ CaretUpDownIcon: () => null }));

vi.mock('react-router', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/client/data/use-project-workspace-query', () => {
  return {
    useProjectWorkspaceQuery: (projectId: string | undefined) =>
      trpc.workspace.listForProject.useQuery(
        { projectId: projectId ?? '' },
        { enabled: Boolean(projectId), staleTime: Infinity, refetchOnWindowFocus: false }
      ),
  };
});

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    workspace: {
      listForProject: {
        useQuery: () => ({ data: queryState }),
      },
    },
  },
}));

vi.mock('@/client/layouts/app-shell/workspace-item-content', () => ({
  WorkspaceItemContent: ({ workspace }: { workspace: { name: string } }) => (
    <span>{workspace.name}</span>
  ),
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectItem: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SelectLabel: ({ children }: { children: ReactNode }) => (
    <div data-testid="group-label">{children}</div>
  ),
  SelectTrigger: ({ children, ...props }: { children: ReactNode; [key: string]: unknown }) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

let root: Root | null = null;

afterEach(() => {
  root?.unmount();
  root = null;
  document.body.innerHTML = '';
  queryState.workspaces = [];
});

describe('WorkspaceSwitcherDropdown', () => {
  it('uses oldest-first order across recovery actions and requests', () => {
    queryState.workspaces = [
      {
        id: 'recovery',
        name: 'Retry provider',
        createdAt: '2026-01-01',
        kanbanColumn: 'WAITING',
        pendingRequestType: null,
        statusReason: {
          code: 'TURN_ACTION',
          label: 'Retry provider',
          tone: 'attention',
          needsUser: true,
        },
        sessionSummaries: [
          {
            sessionId: 'failed',
            inferredAction: {
              kind: 'recovery',
              text: 'Retry provider',
              sourceMessageId: 'reply',
              timestamp: '2026-01-05T12:00:00Z',
            },
          },
        ],
      },
      {
        id: 'pending',
        name: 'Review requested',
        createdAt: '2026-01-02',
        kanbanColumn: 'WAITING',
        pendingRequestType: 'plan_approval',
        sessionSummaries: [
          {
            sessionId: 'review',
            pendingRequestType: 'plan_approval',
            pendingTarget: {
              requestId: 'plan',
              delivery: 'blocking',
              preview: null,
              timestamp: '2026-01-04T12:00:00Z',
            },
          },
        ],
      },
      {
        id: 'working',
        name: 'Agent working',
        createdAt: '2026-01-03',
        kanbanColumn: 'WORKING',
        pendingRequestType: null,
      },
      {
        id: 'done',
        name: 'Completed',
        createdAt: '2026-01-04',
        kanbanColumn: 'DONE',
        pendingRequestType: null,
      },
    ];
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    flushSync(() => {
      root?.render(
        <WorkspaceSwitcherDropdown
          projectSlug="factory-factory"
          projectId="project-1"
          currentWorkspaceId="recovery"
          currentWorkspaceName="Workspace"
          currentBranchName="feature/idle"
        />
      );
    });
    const labels = Array.from(container.querySelectorAll('[data-testid="group-label"]'));
    expect(labels.map((node) => node.textContent)).toEqual([
      'Needs attention · 2',
      'Working · 1',
      'Done · 1',
    ]);
    expect(labels[0]?.parentElement?.textContent).toBe(
      'Needs attention · 2Review requestedRetry provider'
    );
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe(
      'Open workspace menu (Needs attention 2 · Working 1)'
    );
    const counts = container.querySelector('[data-testid="workspace-switcher-counts"]');
    expect(
      Array.from(counts?.querySelectorAll('[data-variant]') ?? []).map((pill) => [
        pill.getAttribute('data-variant'),
        pill.textContent,
      ])
    ).toEqual([
      ['warning', '2'],
      ['secondary', '1'],
    ]);
  });

  it('labels the trigger with the workspace name and shows the branch on hover', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    const render = (name: string, branch: string | null) =>
      flushSync(() => {
        root?.render(
          <WorkspaceSwitcherDropdown
            projectSlug="factory-factory"
            projectId="project-1"
            currentWorkspaceId="workspace-1"
            currentWorkspaceName={name}
            currentBranchName={branch}
          />
        );
      });
    const label = () => container.querySelector('.workspace-switcher-label')?.textContent;
    const title = () =>
      container.querySelector('#workspace-detail-workspace-select')?.getAttribute('title');

    render('Original name', 'feature/original');
    expect(label()).toBe('Original name');
    expect(title()).toBe('feature/original');

    // A rename changes the name but never the branch.
    render('Renamed workspace', 'feature/original');
    expect(label()).toBe('Renamed workspace');
    expect(title()).toBe('feature/original');

    render('No branch yet', null);
    expect(label()).toBe('No branch yet');
    expect(title()).toBe('No branch yet');
  });

  it('keeps a long workspace name shrinkable and clipped at desktop widths', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    flushSync(() => {
      root?.render(
        <WorkspaceSwitcherDropdown
          projectSlug="factory-factory"
          projectId="project-1"
          currentWorkspaceId="workspace-1"
          currentWorkspaceName="A very long workspace name that must not overlap the header actions"
          currentBranchName="feature/long-name"
        />
      );
    });

    const trigger = container.querySelector('#workspace-detail-workspace-select');
    const label = container.querySelector('.workspace-switcher-label');

    expect(trigger?.className).toContain('min-w-0');
    expect(label?.className).toContain('truncate');
    expect(label?.className).not.toContain('md:overflow-visible');
    expect(label?.className).not.toContain('md:text-clip');
  });
});
