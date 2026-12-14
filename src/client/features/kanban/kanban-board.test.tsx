// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppHeaderProvider,
  HeaderLeftStartSlot,
  useAppHeaderSetters,
} from '@/client/components/app-header-context';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { TooltipProvider } from '@/components/ui/tooltip';
import { KanbanBoard } from './kanban-board';
import type { WorkspaceWithKanban } from './kanban-card';
import { KanbanControls } from './kanban-controls';
import {
  clearWorkspaceCreationDraft,
  createWorkspaceCreationDraft,
  getWorkspaceCreationDraftSnapshot,
  loadWorkspaceCreationDraft,
  saveWorkspaceCreationDraft,
} from './workspace-creation-draft-storage';

const mocks = vi.hoisted(() => ({
  isMobile: true,
  showInlineForm: false,
  inlineFormRequest: 0,
  workspaces: [] as WorkspaceWithKanban[],
  workspacesError: null as { message: string } | null,
  refetch: vi.fn(),
  dismissArchiveGitLock: vi.fn(),
  retryGitLockedArchives: vi.fn(),
  archiveWorkspace: vi.fn(async (_workspaceId: string) => undefined),
  toggleWorkspaceRatcheting: vi.fn(),
  renameWorkspace: vi.fn(async (_workspaceId: string, _name: string) => undefined),
  archiveWorkspaces: vi.fn(async (_ids: readonly string[]) => ({ failedIds: [] as string[] })),
  columnProps: [] as Array<{
    column: { id: string };
    workspaces: WorkspaceWithKanban[];
    onArchive: (workspaceId: string) => void;
    onBulkArchive: () => void;
    onToggleRatcheting: (workspaceId: string, enabled: boolean) => void;
    onRename: (workspaceId: string, name: string) => Promise<void>;
  }>,
}));

vi.mock('@/hooks/use-mobile', () => ({
  MOBILE_BREAKPOINT: 768,
  useIsMobile: () => mocks.isMobile,
}));

vi.mock('./kanban-column', () => ({
  getKanbanColumns: () => [
    { id: 'ISSUES', label: 'To Do', description: 'Tasks' },
    { id: 'WORKING', label: 'Working', description: 'Agent is working' },
    { id: 'DONE', label: 'Done', description: 'PR merged' },
    {
      id: 'WAITING',
      label: 'Waiting',
      description: 'Waiting for input',
    },
  ],
  KanbanColumn: (props: (typeof mocks.columnProps)[number]) => {
    mocks.columnProps.push(props);
    return (
      <div data-column={props.column.id}>
        {props.workspaces.map((workspace) => (
          <span key={workspace.id}>{workspace.name}</span>
        ))}
      </div>
    );
  },
}));

vi.mock('./inline-workspace-form', () => ({
  InlineWorkspaceForm: ({
    onCreated,
    onCancel,
  }: {
    onCreated: (id: string) => void;
    onCancel: () => void;
  }) => (
    <div>
      <input aria-label="Task name" defaultValue="New task" />
      <button
        type="button"
        onClick={() => {
          mocks.workspaces = [
            createOptimisticWorkspaceSummary({
              id: 'new-task',
              projectId: 'project-1',
              name: 'New task',
              ratchetEnabled: true,
            }),
            ...mocks.workspaces,
          ];
          onCreated('new-task');
        }}
      >
        Complete creation
      </button>
      <button type="button" onClick={onCancel}>
        Cancel creation
      </button>
    </div>
  ),
}));

// Every board hook reads one merged object; the real provider splits them.
vi.mock('./kanban-context', () => {
  const kanban = () => ({
    projectId: 'project-1',
    projectSlug: 'project',
    issueProvider: 'GITHUB',
    workspaces: mocks.workspaces,
    issues: [],
    isLoading: false,
    error: mocks.workspacesError,
    isFetching: false,
    refetch: mocks.refetch,
    toggleWorkspaceRatcheting: mocks.toggleWorkspaceRatcheting,
    togglingWorkspaceIds: [],
    renameWorkspace: mocks.renameWorkspace,
    // The real context keeps each command for its lifetime (kanban-context.test.tsx).
    archiveWorkspace: mocks.archiveWorkspace,
    archiveWorkspaces: mocks.archiveWorkspaces,
    isSelecting: false,
    startSelecting: vi.fn(),
    stopSelecting: vi.fn(),
    archiveGitLockWorkspaceIds: ['workspace-1'],
    dismissArchiveGitLock: mocks.dismissArchiveGitLock,
    retryGitLockedArchives: mocks.retryGitLockedArchives,
    isBulkArchiving: false,
    isArchiving: false,
    showInlineForm: mocks.showInlineForm,
    setShowInlineForm: (show: boolean) => {
      mocks.showInlineForm = show;
    },
    inlineFormRequest: mocks.inlineFormRequest,
    requestInlineForm: () => {
      mocks.showInlineForm = true;
      mocks.inlineFormRequest += 1;
    },
    syncAndRefetch: vi.fn(),
    isSyncing: false,
  });
  return {
    useKanbanState: kanban,
    useKanbanWorkspaces: kanban,
    useKanbanIssues: kanban,
    useKanbanActions: kanban,
  };
});

// The board's "New Workspace" action lives in the header controls rendered
// beside the board by WorkspacesBoardView.
function TestHeader() {
  const { setLeftStartSlot, setLeftExtraSlot } = useAppHeaderSetters();
  return (
    <header>
      <div ref={setLeftStartSlot} />
      <div ref={setLeftExtraSlot} />
    </header>
  );
}

function BoardWithHeader() {
  return (
    <TooltipProvider>
      <AppHeaderProvider>
        <TestHeader />
        <HeaderLeftStartSlot>
          <span>Board</span>
        </HeaderLeftStartSlot>
        <KanbanControls />
        <KanbanBoard />
      </AppHeaderProvider>
    </TooltipProvider>
  );
}

function findButton(container: HTMLElement, label: string) {
  return [...container.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === label || candidate.getAttribute('aria-label') === label
  );
}

describe('KanbanBoard', () => {
  let container: HTMLDivElement;
  let root: Root;
  let originalActEnvironmentDescriptor: PropertyDescriptor | undefined;

  beforeEach(async () => {
    await loadWorkspaceCreationDraft('project-1').catch(() => undefined);
    const previous = getWorkspaceCreationDraftSnapshot('project-1').draft;
    if (previous) {
      await clearWorkspaceCreationDraft('project-1', previous.revision).catch(() => undefined);
    }
    mocks.isMobile = true;
    mocks.showInlineForm = false;
    mocks.inlineFormRequest = 0;
    mocks.workspacesError = null;
    mocks.refetch.mockClear();
    mocks.archiveWorkspaces.mockClear();
    mocks.workspaces = [
      {
        ...createOptimisticWorkspaceSummary({
          id: 'existing',
          projectId: 'project-1',
          name: 'Existing task',
          ratchetEnabled: true,
        }),
        kanbanColumn: 'WAITING',
      },
    ];
    originalActEnvironmentDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'IS_REACT_ACT_ENVIRONMENT'
    );
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
      configurable: true,
      writable: true,
      value: true,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    try {
      void act(() => root.unmount());
      document.body.innerHTML = '';
    } finally {
      if (originalActEnvironmentDescriptor) {
        Object.defineProperty(
          globalThis,
          'IS_REACT_ACT_ENVIRONMENT',
          originalActEnvironmentDescriptor
        );
      } else {
        Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
      }
    }
  });

  function click(label: string) {
    const button = findButton(container, label);
    expect(button).toBeDefined();
    void act(() => button!.click());
    void act(() => root.render(createElement(BoardWithHeader)));
  }

  function filterInput() {
    return container.querySelector<HTMLInputElement>('input[aria-label="Filter board"]')!;
  }

  function typeFilter(value: string) {
    const input = filterInput();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }

  it('clears the filter only when creation succeeds', () => {
    act(() => root.render(createElement(BoardWithHeader)));
    typeFilter('Existing');
    click('New workspace');
    click('Cancel creation');
    expect(filterInput().value).toBe('Existing');
    click('New workspace');
    click('Complete creation');
    expect(filterInput().value).toBe('');
  });

  it('archives the whole column, including cards the filter hides', async () => {
    mocks.isMobile = false;
    mocks.workspaces = ['Visible done', 'Hidden done'].map((name, index) => ({
      ...createOptimisticWorkspaceSummary({
        id: `done-${index}`,
        projectId: 'project-1',
        name,
        ratchetEnabled: true,
      }),
      status: 'READY' as const,
      isWorking: false,
      kanbanColumn: 'DONE' as const,
      statusReason: {
        code: 'IDLE' as const,
        label: 'No action needed',
        tone: 'neutral' as const,
        needsUser: false,
      },
      gitStats: { total: 1, additions: 1, deletions: 0, hasUncommitted: index === 1 },
    }));
    act(() => root.render(createElement(BoardWithHeader)));
    typeFilter('Visible');
    const done = mocks.columnProps.findLast((props) => props.column.id === 'DONE')!;
    expect(done.workspaces.map((workspace) => workspace.name)).toEqual(['Visible done']);
    act(() => done.onBulkArchive());
    expect(document.body.textContent).toContain('Archive 2 workspaces?');
    expect(document.body.textContent).toContain(
      'This archives every workspace in Done, including any hidden by filters.'
    );
    expect(document.body.textContent).toContain('Uncommitted changes (1): Hidden done');
    expect(document.body.textContent).toContain('Uncommitted changes will be committed');
    expect(mocks.archiveWorkspaces).not.toHaveBeenCalled();
    const confirm = findButton(document.body, 'Archive 2');
    await act(async () => confirm!.click());
    expect(mocks.archiveWorkspaces).toHaveBeenCalledExactlyOnceWith(['done-0', 'done-1']);
  });

  it.each([true, false])(
    'offers a saved draft without reopening an explicitly closed composer (mobile=%s)',
    async (mobile) => {
      mocks.isMobile = mobile;
      await saveWorkspaceCreationDraft('project-1', {
        ...createWorkspaceCreationDraft(),
        prompt: 'Resume this task',
      }).catch(() => undefined);
      act(() => root.render(createElement(BoardWithHeader)));
      expect(container.querySelector('input[aria-label="Task name"]')).toBeNull();
      click('New workspace');
      expect(container.querySelector('input[aria-label="Task name"]')).not.toBeNull();
      click('Cancel creation');
      act(() => root.render(createElement(BoardWithHeader)));
      expect(container.querySelector('input[aria-label="Task name"]')).toBeNull();
      expect(findButton(container, 'New workspace')).toBeDefined();
    }
  );

  it('hides the desktop launch button while creating and restores it after closing', () => {
    mocks.isMobile = false;
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    expect(container.querySelector('input[aria-label="Task name"]')).not.toBeNull();
    expect(findButton(container, 'New workspace')).toBeUndefined();
    click('Cancel creation');
    expect(findButton(container, 'New workspace')).toBeDefined();
    click('New workspace');
    expect(findButton(container, 'New workspace')).toBeUndefined();
    click('Complete creation');
    expect(findButton(container, 'New workspace')).toBeDefined();
  });

  it.each([true, false])(
    'keeps the filter without sort or selection controls (mobile=%s)',
    (mobile) => {
      mocks.isMobile = mobile;
      mocks.columnProps.length = 0;
      act(() => root.render(createElement(BoardWithHeader)));
      expect(container.querySelectorAll('input[aria-label="Filter board"]')).toHaveLength(1);
      expect(Boolean(container.querySelector('header input[aria-label="Filter board"]'))).toBe(
        true
      );
      expect(container.querySelector('[aria-label="Sort workspaces"]')).toBeNull();
      expect(container.textContent).not.toContain('Archive selected');
      expect(mocks.columnProps.length).toBeGreaterThan(0);
      for (const props of mocks.columnProps) {
        expect(props).not.toHaveProperty('onToggleSelected');
        expect(props).not.toHaveProperty('selectedIds');
      }
    }
  );

  it.each([true, false])('shows one board creation button when empty (mobile=%s)', (mobile) => {
    mocks.isMobile = mobile;
    mocks.workspaces = [];
    act(() => root.render(createElement(BoardWithHeader)));
    expect(container.textContent).not.toContain('Create your first workspace');
    const creationButtons = [...container.querySelectorAll('button')].filter(
      (button) =>
        button.textContent === 'New workspace' ||
        button.getAttribute('aria-label') === 'New workspace'
    );
    expect(creationButtons).toHaveLength(1);
    click('New workspace');
    expect(container.querySelector('input[aria-label="Task name"]')).not.toBeNull();
  });

  it('shows the created task at the top of Working on mobile', () => {
    mocks.workspaces.push(
      createOptimisticWorkspaceSummary({
        id: 'older-working',
        projectId: 'project-1',
        name: 'Older working task',
        ratchetEnabled: true,
        createdAt: new Date(Date.now() - 60_000),
      })
    );
    void act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    const oldScrollContainer = container.querySelector<HTMLElement>('[data-mobile-board]')!;
    const workingSection = container.querySelector<HTMLElement>('section[aria-label="Working"]')!;
    const navigation = container.querySelector('nav[aria-label="Board sections"]')!;
    const scrollTo = vi.fn();
    Object.defineProperty(oldScrollContainer, 'scrollTo', { value: scrollTo });
    Object.defineProperty(navigation, 'offsetHeight', { value: 40 });
    vi.spyOn(oldScrollContainer, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 100, 390, 600)
    );
    vi.spyOn(workingSection, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 500, 390, 200)
    );
    oldScrollContainer.scrollTop = 200;
    click('Complete creation');
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 548, behavior: 'instant' });
    expect(
      [...container.querySelectorAll('[data-column="WORKING"] span')].map(
        (card) => card.textContent
      )
    ).toEqual(['New task', 'Older working task']);
    expect(container.querySelector('input[aria-label="Task name"]')).toBeNull();
    expect(oldScrollContainer.isConnected).toBe(true);
  });

  it.each([true, false])('keeps failed setup discoverable in Waiting (mobile=%s)', (mobile) => {
    mocks.isMobile = mobile;
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    click('Complete creation');
    mocks.workspaces = mocks.workspaces.map((workspace) =>
      workspace.id === 'new-task'
        ? {
            ...workspace,
            status: 'FAILED',
            kanbanColumn: 'WAITING',
            isWorking: false,
            initErrorMessage: 'Git worktree failed',
            statusReason: {
              code: 'SETUP_FAILED',
              label: 'Setup failed',
              tone: 'danger',
              needsUser: true,
            },
          }
        : workspace
    );
    act(() => root.render(createElement(BoardWithHeader)));
    expect(container.querySelector('[data-column="WORKING"]')?.textContent).not.toContain(
      'New task'
    );
    expect(container.querySelector('[data-column="WAITING"]')?.textContent).toContain('New task');
    // Remounting the board keeps the failed task supplied by its query visible.
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(createElement(BoardWithHeader)));
    expect(container.querySelector('[data-column="WAITING"]')?.textContent).toContain('New task');
  });

  it('marks the Waiting section link while a workspace needs an answer', () => {
    const waitingLink = () =>
      [...container.querySelectorAll('nav[aria-label="Board sections"] a')].find((link) =>
        link.textContent?.startsWith('Waiting')
      );
    act(() => root.render(createElement(BoardWithHeader)));
    expect(waitingLink()?.querySelector('svg[data-status-tone="attention"]')).toBeNull();

    mocks.workspaces = mocks.workspaces.map((workspace) => ({
      ...workspace,
      pendingRequestType: 'user_question',
    }));
    act(() => root.render(createElement(BoardWithHeader)));
    expect(waitingLink()?.querySelector('svg[data-status-tone="attention"]')).not.toBeNull();
    expect(waitingLink()?.textContent).toContain('Waiting for your answer to a question');
  });

  it('keeps every section mounted when task creation is cancelled', () => {
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    click('Cancel creation');
    expect(container.querySelector('input[aria-label="Task name"]')).toBeNull();
    expect(container.querySelector('[data-column="WORKING"]')).not.toBeNull();
    expect(container.querySelector('[data-column="WAITING"]')?.textContent).toContain(
      'Existing task'
    );
  });

  it('keeps the desktop board visible after creation', () => {
    mocks.isMobile = false;
    void act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    click('Complete creation');
    expect(container.querySelector('[data-column="WORKING"]')?.textContent).toContain('New task');
    expect(container.querySelector('[data-column="WAITING"]')?.textContent).toContain(
      'Existing task'
    );
    expect(container.querySelector('[data-column="DONE"]')).not.toBeNull();
    expect(container.querySelector('input[aria-label="Task name"]')).toBeNull();
  });

  it('creates in Todo on desktop and keeps a mobile shortcut', () => {
    mocks.isMobile = false;
    act(() => root.render(createElement(BoardWithHeader)));
    const buttons = [...container.querySelectorAll('button')];
    expect(buttons.filter((button) => button.textContent === 'New workspace')).toHaveLength(1);
    expect(findButton(container, 'New workspace')?.closest('[data-todo-column]')).not.toBeNull();
    expect(buttons.some((button) => button.textContent === 'New Task')).toBe(false);

    mocks.isMobile = true;
    act(() => root.render(createElement(BoardWithHeader)));
    const mobileButton = findButton(container, 'New workspace');
    expect(mobileButton?.textContent).toBe('New');
    expect(mobileButton).not.toBeNull();
  });

  it('keeps the open form mounted when navigating mobile sections', () => {
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    const formInput = container.querySelector('input[aria-label="Task name"]');
    const waiting = [...container.querySelectorAll('a')].find(
      (link) => link.textContent === 'Waiting 1'
    );
    expect(formInput).not.toBeNull();
    expect(waiting).toBeDefined();
    act(() => waiting!.click());
    expect(container.querySelector('input[aria-label="Task name"]')).toBe(formInput);
    click('New workspace');
    expect(container.querySelector('input[aria-label="Task name"]')).toBe(formInput);
  });

  it('keeps a mobile New Workspace request made before workspaces load', () => {
    const loaded = mocks.workspaces;
    mocks.workspaces = undefined as unknown as WorkspaceWithKanban[];
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    expect(container.querySelector('input[aria-label="Task name"]')).not.toBeNull();
    // Loading data must not unmount an open composer.
    mocks.workspaces = loaded;
    act(() => root.render(createElement(BoardWithHeader)));
    expect(container.querySelector('input[aria-label="Task name"]')).not.toBeNull();
    expect(container.querySelector('[data-column="WAITING"]')).not.toBeNull();
  });

  it('shows a failed load as an error with Retry, not as an empty board', () => {
    mocks.workspaces = undefined as unknown as WorkspaceWithKanban[];
    mocks.workspacesError = { message: 'Database is locked' };
    act(() => root.render(createElement(BoardWithHeader)));
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't load workspaces");
    expect(alert?.textContent).toContain('Database is locked');
    act(() => alert?.querySelector('button')?.click());
    expect(mocks.refetch).toHaveBeenCalledOnce();
  });

  it('keeps the board and an open composer when a background refresh fails', () => {
    act(() => root.render(createElement(BoardWithHeader)));
    click('New workspace');
    const formInput = container.querySelector('input[aria-label="Task name"]');
    expect(formInput).not.toBeNull();
    mocks.workspacesError = { message: 'Failed to fetch' };
    act(() => root.render(createElement(BoardWithHeader)));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain("Couldn't refresh workspaces");
    expect(container.querySelector('input[aria-label="Task name"]')).toBe(formInput);
    expect(container.querySelector('[data-column="WAITING"]')).not.toBeNull();
  });

  it('renders Git index-lock recovery on mobile', () => {
    void act(() => {
      root.render(createElement(BoardWithHeader));
    });

    expect(document.body.textContent).toContain('Git is locked');
    expect(document.body.textContent).toContain('Remove Lock and Archive');
  });

  it('passes card handlers with stable identities so memoized cards can skip renders', () => {
    mocks.columnProps.length = 0;
    void act(() => {
      root.render(createElement(BoardWithHeader));
    });
    void act(() => {
      root.render(createElement(BoardWithHeader));
    });

    const [first, last] = [mocks.columnProps[0], mocks.columnProps.at(-1)];
    expect(mocks.columnProps.length).toBeGreaterThan(1);
    expect(last?.onArchive).toBe(first?.onArchive);
    expect(last?.onToggleRatcheting).toBe(first?.onToggleRatcheting);
    expect(last?.onRename).toBe(first?.onRename);

    last?.onArchive('workspace-2');
    expect(mocks.archiveWorkspace).toHaveBeenCalledWith('workspace-2');
  });
});
