// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { getQueryKey } from '@trpc/react-query';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import type {
  useKanbanActions,
  useKanbanIssues,
  useKanbanState,
  useKanbanWorkspaces,
} from '@/client/features/kanban/kanban-context';
import { TooltipProvider } from '@/components/ui/tooltip';
import { WorkspacesBoardView } from './workspaces-board-view';

type Workspace = {
  id: string;
  name: string;
  kanbanColumn: 'WAITING' | 'WORKING';
  createdAt: string;
  prSummary: { openCount: number };
};
type WorkspaceList = { workspaces: Workspace[]; reviewCount: number };

const mocks = vi.hoisted(() => ({
  isMobile: false,
  context: null as
    | (ReturnType<typeof useKanbanState> &
        ReturnType<typeof useKanbanWorkspaces> &
        ReturnType<typeof useKanbanIssues> &
        ReturnType<typeof useKanbanActions>)
    | null,
  rename: vi.fn(),
  archive: vi.fn(),
  archiveMany: vi.fn(),
  cancel: vi.fn(),
  refetch: vi.fn(),
  listInvalidate: vi.fn(),
  invalidate: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: mocks.toastError } }));
vi.mock('@/client/features/project-issues/use-project-issues', () => ({
  useProjectIssues: () => ({ issues: [], isLoading: false, refetch: vi.fn() }),
}));
vi.mock('@/client/features/workspace/use-toggle-ratcheting', () => ({
  useToggleRatcheting: () => ({ mutate: vi.fn(), pendingWorkspaceIds: [] }),
}));
vi.mock('@/hooks/use-mobile', () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => mocks.isMobile,
}));
vi.mock('@/client/components/app-header-context', () => ({
  useAppHeader: () => undefined,
  HeaderLeftStartSlot: ({ children }: { children: ReactNode }) => children,
  HeaderRightSlot: () => null,
  HeaderLeftExtraSlot: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/client/layouts/app-shell/project-header', () => ({
  ProjectHeader: () => null,
}));
vi.mock('@/client/features/kanban', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/client/features/kanban')>();
  const kanban = await vi.importActual<typeof import('@/client/features/kanban/kanban-context')>(
    '@/client/features/kanban/kanban-context'
  );
  function Probe() {
    mocks.context = {
      ...kanban.useKanbanState(),
      ...kanban.useKanbanWorkspaces(),
      ...kanban.useKanbanIssues(),
      ...kanban.useKanbanActions(),
    };
    return <div>Project: {mocks.context.projectId}</div>;
  }
  return {
    ...actual,
    KanbanBoard: () => (
      <>
        <Probe />
        <actual.KanbanBoard />
      </>
    ),
    KanbanControls: () => null,
  };
});
vi.mock('@/client/features/kanban/kanban-column', () => ({
  getKanbanColumns: () =>
    mocks.isMobile
      ? [
          { id: 'WAITING', label: 'Waiting' },
          { id: 'WORKING', label: 'Working' },
          { id: 'ISSUES', label: 'Issues' },
        ]
      : [{ id: 'WAITING', label: 'Waiting' }],
  KanbanColumn: ({
    column,
    workspaces,
    onBulkArchive,
  }: {
    column: { id: string };
    workspaces: Workspace[];
    onBulkArchive: () => void;
  }) => (
    <div data-column={column.id}>
      {workspaces.map((workspace) => (
        <span key={workspace.id}>{workspace.id}</span>
      ))}
      <button type="button" onClick={onBulkArchive}>
        Archive column
      </button>
    </div>
  ),
}));
vi.mock('@/client/features/kanban/quick-chat-sheet', () => ({
  QuickChatSheetBody: ({ workspaceId }: { workspaceId: string | null }) =>
    workspaceId ? <div>Quick Chat: {workspaceId}</div> : null,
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
    useUtils: () => ({
      workspace: {
        listForProject: {
          cancel: mocks.cancel,
          invalidate: mocks.listInvalidate,
          getData: ({ projectId }: { projectId: string }) => getList(projectId),
          setData: (
            { projectId }: { projectId: string },
            update: (old: WorkspaceList | undefined) => WorkspaceList
          ) => {
            setList(projectId, update(getList(projectId)));
          },
        },
        get: { invalidate: mocks.invalidate },
      },
    }),
    workspace: {
      unreadMailCounts: { useQuery: () => ({ data: {} }) },
      listForProject: {
        _def: () => ({ path: ['workspace', 'listForProject'] }),
        useQuery: ({ projectId }: { projectId: string }) => ({
          data: getList(projectId),
          isLoading: !getList(projectId),
          isError: false,
          error: null,
          refetch: () => mocks.refetch(projectId),
        }),
      },
      syncAllPRStatuses: { useMutation: () => ({ mutate: vi.fn(), isPending: false }) },
      // Runs the shared hook's success handler, which owns the post-rename refresh.
      rename: {
        useMutation: (options: {
          onSuccess?: (result: unknown, input: unknown) => Promise<unknown> | undefined;
        }) => ({
          mutateAsync: async (input: unknown) => {
            const result: unknown = await mocks.rename(input);
            await options.onSuccess?.(result, input);
            return result;
          },
        }),
      },
      archive: { useMutation: () => ({ mutateAsync: mocks.archive }) },
      archiveMany: { useMutation: () => ({ mutateAsync: mocks.archiveMany, isPending: false }) },
    },
  },
}));

const gitLockError = {
  data: { code: 'CONFLICT', applicationErrorKind: 'GIT_INDEX_LOCKED' },
  message: 'Git is locked',
};

function list(projectId: string): WorkspaceList {
  return {
    workspaces: [1, 2].map((id) => ({
      id: `${projectId}-${id}`,
      name: `Workspace ${projectId}-${id}`,
      kanbanColumn: 'WAITING',
      createdAt: '2026-01-01',
      prSummary: { openCount: 0 },
    })),
    reviewCount: 0,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let queryClient: QueryClient;
let root: Root;
let container: HTMLDivElement;
let actDescriptor: PropertyDescriptor | undefined;

function listKey(projectId: string) {
  return getQueryKey(trpc.workspace.listForProject, { projectId }, 'query');
}
function getList(projectId: string) {
  return queryClient.getQueryData<WorkspaceList>(listKey(projectId));
}
function setList(projectId: string, data: WorkspaceList) {
  queryClient.setQueryData(listKey(projectId), data);
}
function deleteList(projectId: string) {
  queryClient.removeQueries({ queryKey: listKey(projectId), exact: true });
}

async function render(projectId: string) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <WorkspacesBoardView
            projectId={projectId}
            slug={projectId}
            projects={[]}
            issueProvider="GITHUB"
          />
        </TooltipProvider>
      </QueryClientProvider>
    )
  );
}

async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find((item) => item.textContent === text);
  expect(button, `Missing button: ${text}`).toBeDefined();
  await act(async () => button!.click());
}

beforeEach(() => {
  actDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    value: true,
    writable: true,
    configurable: true,
  });
  vi.resetAllMocks();
  mocks.isMobile = false;
  mocks.context = null;
  queryClient = new QueryClient();
  for (const projectId of ['a', 'b', 'c']) {
    setList(projectId, list(projectId));
  }
  mocks.archive.mockResolvedValue(undefined);
  mocks.archiveMany.mockImplementation(async ({ ids }: { ids: string[] }) => ({
    results: ids.map((id) => ({ id, success: true })),
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  queryClient.clear();
  document.body.innerHTML = '';
  if (actDescriptor) {
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', actDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
  }
});

describe('WorkspacesBoardView project lifetime', () => {
  it.each([
    ['success', 'b'],
    ['failure', 'b'],
    ['success', 'a'],
    ['failure', 'a'],
  ] as const)(
    'keeps delayed rename %s owned by its origin while %s is selected',
    async (outcome, selectedProject) => {
      const request = deferred<{ id: string; projectId: string }>();
      mocks.rename.mockReturnValueOnce(request.promise);
      await render('a');
      let save!: Promise<void>;
      await act(() => {
        save = mocks.context!.renameWorkspace('a-1', 'Mock rename');
        // Observe rejection before deliberately rejecting the deferred transport.
        void save.catch(() => undefined);
      });
      await render('b');
      if (selectedProject === 'a') {
        await render('a');
      }
      await act(() => mocks.context!.openQuickChat(`${selectedProject}-2`));
      const current = mocks.context!;
      await act(async () => {
        if (outcome === 'success') {
          request.resolve({ id: 'a-1', projectId: 'a' });
        } else {
          request.reject(new Error('Mock rename failure'));
        }
        await save.catch(() => undefined);
      });
      expect(mocks.rename).toHaveBeenCalledExactlyOnceWith({ id: 'a-1', name: 'Mock rename' });
      expect(mocks.context).toBe(current);
      expect(current.projectId).toBe(selectedProject);
      expect(current.quickChatWorkspaceId).toBe(`${selectedProject}-2`);
      expect(current.archiveGitLockWorkspaceIds).toEqual([]);
      // The refresh targets the renamed workspace's own project, whichever is selected.
      expect(mocks.refetch).not.toHaveBeenCalled();
      if (outcome === 'success') {
        expect(mocks.listInvalidate).toHaveBeenCalledExactlyOnceWith({ projectId: 'a' });
        expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith({ id: 'a-1' });
      } else {
        expect(mocks.listInvalidate).not.toHaveBeenCalled();
        expect(mocks.invalidate).not.toHaveBeenCalled();
      }
    }
  );

  it('preserves board state when the same project rerenders', async () => {
    await render('a');
    await act(() => {
      mocks.context!.openQuickChat('a-1');
      mocks.context!.setShowInlineForm(true);
    });
    await render('a');
    expect(mocks.context!.quickChatWorkspaceId).toBe('a-1');
    expect(mocks.context!.showInlineForm).toBe(true);
  });

  it('clears recovery, Quick Chat and form state before showing another project', async () => {
    await render('a');
    mocks.archive.mockRejectedValueOnce(gitLockError);
    await act(async () => {
      mocks.context!.openQuickChat('a-1');
      mocks.context!.setShowInlineForm(true);
      await mocks.context!.archiveWorkspace('a-1');
    });
    expect(document.body.textContent).toContain('Git is locked');
    expect(document.body.textContent).toContain('Quick Chat: a-1');
    await render('b');
    expect(mocks.context!.projectId).toBe('b');
    expect(mocks.context!.archiveGitLockWorkspaceIds).toEqual([]);
    expect(mocks.context!.quickChatWorkspaceId).toBeNull();
    expect(mocks.context!.showInlineForm).toBe(false);
    expect(document.body.textContent).not.toContain('Git is locked');
    expect(document.body.textContent).not.toContain('Quick Chat: a-1');
    await act(async () => mocks.context!.retryGitLockedArchives(true));
    expect(mocks.archive).toHaveBeenCalledTimes(1);
  });

  it('drops a pending column confirmation on project switch', async () => {
    await render('a');
    await click('Archive column');
    expect(document.body.textContent).toContain('Archive 2 workspaces?');
    await render('b');
    expect(document.body.textContent).not.toContain('Archive 2 workspaces?');
    expect(mocks.archiveMany).not.toHaveBeenCalled();
    await click('Archive column');
    await click('Archive 2');
    expect(mocks.archiveMany).toHaveBeenCalledExactlyOnceWith({
      projectId: 'b',
      ids: ['b-1', 'b-2'],
    });
  });

  it('starts fresh after rapid A to B to C to A switching', async () => {
    for (const projectId of ['a', 'b', 'c', 'a']) {
      await render(projectId);
      expect(mocks.context!.quickChatWorkspaceId).toBeNull();
      expect(mocks.context!.showInlineForm).toBe(false);
      expect(mocks.context!.workspaces?.map((workspace) => workspace.id)).toEqual([
        `${projectId}-1`,
        `${projectId}-2`,
      ]);
      await act(() => {
        mocks.context!.openQuickChat(`${projectId}-1`);
        mocks.context!.setShowInlineForm(true);
      });
    }
  });

  it('renders the mocked mobile sections and resets them between projects', async () => {
    mocks.isMobile = true;
    let previousScroll: HTMLElement | null = null;
    for (const projectId of ['a', 'b', 'c', 'a']) {
      await render(projectId);
      const scroll = container.querySelector<HTMLElement>('[data-mobile-board]')!;
      expect(scroll).not.toBe(previousScroll);
      expect(scroll.scrollTop).toBe(0);
      expect(
        [...scroll.querySelectorAll('section')].map((section) => section.getAttribute('aria-label'))
      ).toEqual(['Waiting', 'Working', 'Issues']);
      expect(scroll.querySelector('[data-todo-column]')).not.toBeNull();
      scroll.scrollTop = 200;
      previousScroll = scroll;
      expect(container.querySelectorAll('[data-column]')).toHaveLength(2);
      expect(container.querySelector('[data-column="WAITING"]')?.textContent).toContain(
        `${projectId}-1`
      );
      expect(container.querySelectorAll('[data-mobile-board]')).toHaveLength(1);
    }
    setList('b', { workspaces: [], reviewCount: 0 });
    await render('b');
    expect(container.querySelectorAll('[data-column]')).toHaveLength(2);
    expect(container.querySelector('[data-column="WAITING"]')?.textContent).not.toContain('a-1');
  });

  it('keeps old Quick Chat closed while the next project bootstrap is delayed', async () => {
    await render('a');
    await act(() => mocks.context!.openQuickChat('a-1'));
    deleteList('b');
    await render('b');
    expect(mocks.context!.isLoading).toBe(true);
    expect(mocks.context!.quickChatWorkspaceId).toBeNull();
    expect(mocks.context!.workspaces).toBeUndefined();
    expect(document.body.textContent).not.toContain('a-1');
    setList('b', list('b'));
    await render('b');
    expect(mocks.context!.workspaces?.map((workspace) => workspace.id)).toEqual(['b-1', 'b-2']);
    expect(mocks.context!.quickChatWorkspaceId).toBeNull();
  });

  it('reconciles a delayed successful archive only with its originating project', async () => {
    await render('a');
    const pending = deferred<void>();
    mocks.archive.mockReturnValueOnce(pending.promise);
    let archive!: Promise<void>;
    await act(() => {
      archive = mocks.context!.archiveWorkspace('a-1');
    });
    await render('b');
    await act(async () => {
      pending.resolve();
      await archive;
    });
    expect(mocks.listInvalidate).toHaveBeenCalledExactlyOnceWith({ projectId: 'a' });
    expect(mocks.refetch).not.toHaveBeenCalled();
    expect(mocks.invalidate).toHaveBeenCalledExactlyOnceWith({ id: 'a-1' });
    expect(getList('a')?.workspaces.map((workspace) => workspace.id)).toEqual(['a-2']);
    expect(getList('b')).toEqual(list('b'));
    expect(mocks.context!.workspaces?.map((workspace) => workspace.id)).toEqual(['b-1', 'b-2']);
  });

  it.each(['b', 'a'])(
    'isolates a delayed archive failure after switching away and ending on %s',
    async (destination) => {
      await render('a');
      const pending = deferred<void>();
      mocks.archive.mockReturnValueOnce(pending.promise);
      let archive!: Promise<void>;
      await act(() => {
        archive = mocks.context!.archiveWorkspace('a-1');
      });
      expect(mocks.archive).toHaveBeenCalledWith({ id: 'a-1' });
      await render('b');
      if (destination === 'a') {
        await render('a');
      }
      await act(async () => {
        pending.reject(gitLockError);
        await archive;
      });
      await render(destination);
      expect(mocks.context!.archiveGitLockWorkspaceIds).toEqual([]);
      expect(document.body.textContent).not.toContain('Git is locked');
      expect(getList('a')?.workspaces.map((workspace) => workspace.id)).toEqual(['a-1', 'a-2']);
      expect(getList('b')).toEqual(list('b'));
      await act(async () => mocks.context!.retryGitLockedArchives(true));
      expect(mocks.archive).toHaveBeenCalledTimes(1);
    }
  );

  it('isolates delayed bulk recovery and keeps current-project archive identity', async () => {
    await render('a');
    const pending = deferred<{
      results: Array<
        | { id: string; success: true }
        | { id: string; success: false; code: string; applicationErrorKind: string }
      >;
    }>();
    mocks.archiveMany.mockReturnValueOnce(pending.promise);
    let archive!: Promise<{ failedIds: string[] }>;
    await act(() => {
      archive = mocks.context!.archiveWorkspaces(['a-1', 'a-2']);
    });
    expect(mocks.archiveMany).toHaveBeenCalledWith({ projectId: 'a', ids: ['a-1', 'a-2'] });
    await render('b');
    await act(async () => {
      pending.resolve({
        results: [
          { id: 'a-1', success: false, code: 'CONFLICT', applicationErrorKind: 'GIT_INDEX_LOCKED' },
          { id: 'a-2', success: true },
        ],
      });
      await archive;
    });
    expect(mocks.context!.archiveGitLockWorkspaceIds).toEqual([]);
    expect(mocks.listInvalidate).toHaveBeenCalledWith({ projectId: 'a' });
    expect(mocks.refetch).not.toHaveBeenCalled();
    expect(getList('b')).toEqual(list('b'));

    mocks.archive.mockRejectedValueOnce(gitLockError);
    await act(async () => mocks.context!.archiveWorkspace('b-1'));
    expect(mocks.context!.archiveGitLockWorkspaceIds).toEqual(['b-1']);
    await click('Remove Lock and Archive');
    expect(mocks.archive.mock.calls.map(([input]) => input)).toEqual([
      { id: 'b-1' },
      { id: 'b-1', removeGitIndexLock: true },
    ]);
    expect(getList('a')?.workspaces.map((workspace) => workspace.id)).toEqual(['a-1']);
    expect(getList('b')?.workspaces.map((workspace) => workspace.id)).toEqual(['b-2']);
  });
});

describe('WorkspacesBoardView new workspace URL request', () => {
  async function renderRequest(openNewWorkspaceForm: boolean, onOpened: () => void) {
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <WorkspacesBoardView
            projectId="a"
            slug="a"
            projects={[]}
            issueProvider="GITHUB"
            openNewWorkspaceForm={openNewWorkspaceForm}
            onNewWorkspaceFormOpened={onOpened}
          />
        </QueryClientProvider>
      )
    );
  }

  it('opens the inline form once and lets the route consume the request', async () => {
    const onOpened = vi.fn();
    await renderRequest(true, onOpened);
    expect(mocks.context!.showInlineForm).toBe(true);
    expect(onOpened).toHaveBeenCalledOnce();
    await renderRequest(false, onOpened);
    expect(onOpened).toHaveBeenCalledOnce();
  });

  it('opens the inline form for a request that arrives while the board is shown', async () => {
    const onOpened = vi.fn();
    await renderRequest(false, onOpened);
    expect(mocks.context!.showInlineForm).toBe(false);
    expect(onOpened).not.toHaveBeenCalled();
    await renderRequest(true, onOpened);
    expect(mocks.context!.showInlineForm).toBe(true);
    expect(onOpened).toHaveBeenCalledOnce();
  });

  it('leaves the form closed without a request', async () => {
    await render('a');
    expect(mocks.context!.showInlineForm).toBe(false);
  });
});
