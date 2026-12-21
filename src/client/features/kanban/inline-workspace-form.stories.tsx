import type { Meta, StoryObj } from '@storybook/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { useState } from 'react';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { trpc, type AppRouter } from '@/client/data/trpc';
import { useProjectWorkspaceQuery } from '@/client/data/use-project-workspace-query';
import { Button } from '@/components/ui/button';
import type { ChatProvider } from '@/shared/chat-capabilities';
import { InlineWorkspaceForm } from './inline-workspace-form';
import { KanbanCard } from './kanban-card';
import {
  createWorkspaceCreationDraft,
  WORKSPACE_DRAFT_DATABASE_NAME,
  WORKSPACE_DRAFT_DATABASE_VERSION,
  WORKSPACE_DRAFT_STORE_NAME,
  getWorkspaceCreationDraftSnapshot,
  saveWorkspaceCreationDraft,
} from './workspace-creation-draft-storage';
import { WorkspaceCreationImageDropZone } from './workspace-creation-image-drop-zone';

const onCreate = fn();
const onCancel = fn();

function readPersistedDraft(projectId: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(WORKSPACE_DRAFT_DATABASE_NAME, WORKSPACE_DRAFT_DATABASE_VERSION);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction(WORKSPACE_DRAFT_STORE_NAME, 'readonly');
      const read = transaction.objectStore(WORKSPACE_DRAFT_STORE_NAME).get(projectId);
      read.onsuccess = () => resolve(read.result);
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

function previewLaunchOptions(input: unknown) {
  const record = typeof input === 'object' && input !== null ? input : {};
  const provider = 'provider' in record && record.provider === 'CLAUDE' ? 'CLAUDE' : 'CODEX';
  const model = 'model' in record && typeof record.model === 'string' ? record.model : 'default';
  const values =
    provider === 'CLAUDE'
      ? ['default', 'low', 'medium', 'high', 'xhigh', 'max']
      : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  return {
    provider,
    model,
    reasoning: {
      options: values.map((value) => ({
        value,
        label: value === 'xhigh' ? 'Extra high' : value.slice(0, 1).toUpperCase() + value.slice(1),
      })),
      selected: provider === 'CLAUDE' ? 'default' : 'high',
      defaultValue: provider === 'CLAUDE' ? 'default' : 'low',
    },
    planMode: { supported: true, selected: false },
    accessMode: {
      options:
        provider === 'CODEX'
          ? [
              { value: 'read-only', label: 'Read only' },
              { value: 'workspace-write', label: 'Workspace write' },
              { value: 'agent-full-access', label: 'Full access' },
            ]
          : [
              { value: 'default', label: 'Default' },
              { value: 'acceptEdits', label: 'Accept edits' },
            ],
      selected: provider === 'CODEX' ? 'read-only' : 'default',
    },
  };
}

function previewResponse(path: string, input: unknown, provider: ChatProvider) {
  if (path === 'session.getLaunchOptions') {
    return previewLaunchOptions(input);
  }
  const responses: Record<string, unknown> = {
    'claudeAccounts.list': [],
    'codexAccounts.list': [
      { id: 'personal', label: 'Personal', authenticated: true, enabled: true },
      { id: 'work', label: 'Work', authenticated: true, enabled: true },
    ],
    'userSettings.get': {
      defaultSessionProvider: provider,
      defaultClaudeModel: 'sonnet',
      defaultCodexModel: 'gpt-6.1-sol',
      ratchetEnabled: false,
      defaultClaudeReasoningEffort: null,
      defaultCodexReasoningEffort: 'high',
    },
    'userSettings.getProviderOptions': {
      CLAUDE: {
        models: [
          { value: 'sonnet', label: 'Sonnet' },
          { value: 'opus', label: 'Opus' },
        ],
      },
      CODEX: {
        models: [
          { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
          { value: 'six-luna', label: '6 Luna' },
        ],
      },
    },
    'project.listSlashCommands': { commands: [] },
    'project.listAllFiles': { files: [] },
    'workspace.listForProject': { workspaces: [], reviewCount: 0 },
    'periodicTask.create': {
      name: 'Retained periodic review',
      projectId: 'preview-periodic-success',
    },
    'workspace.create': {
      id: 'preview-workspace',
      projectId: 'preview-project',
      name: 'Preview workspace',
      status: 'NEW',
      createdAt: new Date(),
      ratchetEnabled: false,
    },
  };
  return responses[path] ?? {};
}
function previewShouldWait(
  path: string,
  loading: boolean,
  catalogLoading: boolean,
  creationPending: boolean
) {
  return (
    (path === 'userSettings.get' && loading) ||
    (path === 'userSettings.getProviderOptions' && catalogLoading) ||
    (path === 'workspace.create' && creationPending)
  );
}

function previewLink(
  provider: ChatProvider,
  loading: boolean,
  catalogLoading: boolean,
  creationError?: string,
  creationPending = false
): TRPCLink<AppRouter> {
  return () =>
    ({ op }) =>
      observable((observer) => {
        if (previewShouldWait(op.path, loading, catalogLoading, creationPending)) {
          return;
        }
        if (op.type === 'mutation') {
          onCreate(op.input);
          if (creationError) {
            observer.error(TRPCClientError.from(new Error(creationError)));
            return;
          }
        }
        observer.next({ result: { data: previewResponse(op.path, op.input, provider) } });
        observer.complete();
      });
}

function WorkspaceLaunchProgress({ projectId }: { projectId: string }) {
  const { data } = useProjectWorkspaceQuery(projectId);
  return (
    <section aria-label="Working" className="space-y-3">
      <h3 className="font-semibold text-sm">Working</h3>
      {data?.workspaces.map((workspace) => (
        <KanbanCard key={workspace.id} workspace={workspace} projectSlug="preview" />
      ))}
    </section>
  );
}

/** All requests stay inside this preview transport, including launch button clicks. */
function WorkspaceCreationPreviewSession({
  provider = 'CODEX',
  loading = false,
  catalogLoading = false,
  compact = false,
  startCollapsed = false,
  projectId = 'preview-project',
  creationError,
  creationPending = false,
  imageDrop = false,
  purpose,
}: {
  provider?: ChatProvider;
  loading?: boolean;
  catalogLoading?: boolean;
  compact?: boolean;
  startCollapsed?: boolean;
  projectId?: string;
  creationError?: string;
  creationPending?: boolean;
  imageDrop?: boolean;
  purpose?: 'event-agent';
}) {
  const [open, setOpen] = useState(!startCollapsed);
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  const [client] = useState(() =>
    trpc.createClient({
      links: [previewLink(provider, loading, catalogLoading, creationError, creationPending)],
    })
  );
  return (
    <QueryClientProvider client={queryClient}>
      <trpc.Provider client={client} queryClient={queryClient}>
        <div
          className="max-w-full"
          style={{
            width: compact ? 'min(20rem, calc(100vw - 2rem))' : 'min(40rem, calc(100vw - 2rem))',
          }}
        >
          {creationPending && <h3 className="font-semibold text-sm mb-3">To Do</h3>}
          {open ? (
            <InlineWorkspaceForm
              purpose={purpose}
              projectId={projectId}
              existingNames={[]}
              onCreated={() => {
                if (startCollapsed) {
                  setOpen(false);
                }
              }}
              onCancel={() => {
                onCancel();
                if (startCollapsed) {
                  setOpen(false);
                }
              }}
            />
          ) : (
            <Button variant="outline" onClick={() => setOpen(true)}>
              New workspace
            </Button>
          )}
          {creationPending && <WorkspaceLaunchProgress projectId={projectId} />}
          {imageDrop && (
            <WorkspaceCreationImageDropZone
              projectId={projectId}
              onDropAccepted={() => setOpen(true)}
            >
              <p className="mt-3 rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
                Drop an image here to start a workspace
              </p>
            </WorkspaceCreationImageDropZone>
          )}
        </div>
      </trpc.Provider>
    </QueryClientProvider>
  );
}

function WorkspaceCreationPreview(props: {
  provider?: ChatProvider;
  loading?: boolean;
  catalogLoading?: boolean;
  compact?: boolean;
  startCollapsed?: boolean;
  projectId?: string;
  creationError?: string;
  creationPending?: boolean;
  imageDrop?: boolean;
  purpose?: 'event-agent';
}) {
  const key = `${props.projectId ?? 'preview-project'}:${props.provider ?? 'CODEX'}:${Boolean(props.loading)}:${Boolean(props.catalogLoading)}:${Boolean(props.startCollapsed)}:${props.creationError ?? ''}:${Boolean(props.creationPending)}:${Boolean(props.imageDrop)}:${props.purpose ?? 'workspace'}`;
  return <WorkspaceCreationPreviewSession key={key} {...props} />;
}

const meta = {
  title: 'Board/InlineWorkspaceForm',
  component: WorkspaceCreationPreview,
  parameters: { layout: 'centered' },
} satisfies Meta<typeof WorkspaceCreationPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SavedCodexDefaults: Story = {};
export const OverflowingPrompt: Story = {
  args: { projectId: 'preview-overflowing-prompt' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole('textbox') as HTMLTextAreaElement;
    await waitFor(() => expect(input).toBeEnabled());
    await userEvent.clear(input);
    await userEvent.type(input, 'A long task instruction.\n'.repeat(20));
    await expect(input.scrollHeight).toBeGreaterThan(input.clientHeight);
    await expect(input.getBoundingClientRect().height).toBeLessThanOrEqual(240);
    // userEvent edits are synthetic; establish the native caret scroll first.
    input.scrollTop = input.scrollHeight;
    await userEvent.type(input, 'Continue typing here');
    await waitFor(() => expect(input.scrollTop).toBeGreaterThan(0));
    await expect(input.scrollHeight - input.clientHeight - input.scrollTop).toBeLessThanOrEqual(1);
    await userEvent.clear(input);
    await waitFor(() => expect(input.getBoundingClientRect().height).toBeLessThan(100));
    canvasElement.dataset.promptScrollVerified = 'true';
  },
};
export const OpenFromButton: Story = { args: { startCollapsed: true } };
export const SavedClaudeDefaults: Story = { args: { provider: 'CLAUDE' } };
export const Dark: Story = { globals: { theme: 'dark' } };
export const Loading: Story = { args: { loading: true } };
export const CatalogLoading: Story = { args: { catalogLoading: true } };
export const LaunchInProgress: Story = {
  args: { projectId: 'preview-launch-pending', creationPending: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const launch = await canvas.findByRole('button', { name: /^Launch$/ });
    await waitFor(() => expect(launch).toBeEnabled());
    await userEvent.type(canvas.getByRole('textbox'), 'Smooth workspace launch');
    await userEvent.click(launch);
    await waitFor(() => expect(canvas.queryByRole('textbox')).not.toBeInTheDocument());
    await expect(
      await within(canvas.getByRole('region', { name: 'Working' })).findByText(
        'Setting up workspace'
      )
    ).toBeVisible();
    await expect(canvas.queryByRole('button', { name: /^Launch$/ })).not.toBeInTheDocument();
  },
};
/** Dropped images queue until the lazily loaded draft code appends them. */
export const ImageDropToCreate: Story = {
  args: { startCollapsed: true, imageDrop: true, projectId: 'preview-image-drop' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const transfer = new DataTransfer();
    transfer.items.add(new File(['image'], 'reference.png', { type: 'image/png' }));
    canvas
      .getByText('Drop an image here to start a workspace')
      .dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })
      );
    await expect(await canvas.findByAltText('reference.png')).toBeVisible();
    await expect(canvas.getByRole('textbox')).toBeVisible();
  },
};
export const Narrow: Story = {
  args: { compact: true },
  globals: { viewport: { value: 'mobile1', isRotated: false } },
};
export const NarrowDark: Story = { ...Narrow, globals: { theme: 'dark' } };
export const Sidebar: Story = {
  decorators: [
    (Story) => (
      <div className="w-72">
        <Story />
      </div>
    ),
  ],
  globals: { theme: 'dark' },
};
export const SidebarClaude: Story = { ...Sidebar, args: { provider: 'CLAUDE' } };
export const SidebarSettings: Story = {
  ...Sidebar,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await canvas.findByRole('button', { name: 'Thinking level: High' });
    await userEvent.click(canvas.getByRole('button', { name: 'Workspace settings' }));
    const settings = within(canvasElement.ownerDocument.body).getByRole('dialog', {
      name: 'Workspace settings',
    });
    await waitFor(() =>
      expect(within(settings).getByRole('button', { name: 'Codex account: Auto' })).toBeVisible()
    );
    await userEvent.click(within(settings).getByRole('button', { name: 'Planning: Off' }));
    await expect(within(settings).getByRole('button', { name: 'Planning: On' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  },
};

async function selectSidebarLaunchMode(canvasElement: HTMLElement, mode: string) {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole('button', { name: 'Choose launch mode' }));
  await userEvent.click(
    within(canvasElement.ownerDocument.body).getByRole('menuitem', { name: mode })
  );
  const cancel = (await canvas.findByRole('button', { name: 'Cancel' })).getBoundingClientRect();
  const menu = canvas.getByRole('button', { name: 'Choose launch mode' }).getBoundingClientRect();
  const card = canvasElement.querySelector('[data-slot="card"]')?.getBoundingClientRect();
  await expect(card).toBeDefined();
  await expect(menu.top).toBe(cancel.top);
  await expect(menu.right).toBeLessThanOrEqual(card?.right ?? 0);
}

export const SidebarPeriodicTask: Story = {
  ...Sidebar,
  play: ({ canvasElement }) => selectSidebarLaunchMode(canvasElement, 'Create automation'),
};

export const RestoredDraft: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const prompt = await canvas.findByRole('textbox');
    // toHaveValue compares with lodash and ignores asymmetric matchers.
    await waitFor(() => expect(prompt).toHaveDisplayValue(/Investigate/));
    await expect(canvas.queryByRole('button', { name: 'Discard draft' })).not.toBeInTheDocument();
    await userEvent.clear(prompt);
    await expect(prompt).toHaveValue('');
    await expect(canvas.getByText('setup-notes.txt')).toBeVisible();
  },
  args: { projectId: 'preview-restored-draft' },
  loaders: [
    async () => {
      await saveWorkspaceCreationDraft('preview-restored-draft', {
        ...createWorkspaceCreationDraft(),
        prompt:
          'Investigate the failing workspace setup and preserve these notes.\nResume this task after checking the board.',
        attachments: [
          {
            id: 'notes',
            name: 'setup-notes.txt',
            type: 'text/plain',
            size: 19,
            data: 'Keep the worktree.',
            contentType: 'text',
          },
        ],
        launchSelection: {
          provider: 'CODEX',
          defaults: { defaultSessionProvider: 'CODEX', defaultCodexModel: 'gpt-6.1-sol' },
          drafts: { CODEX: { reasoningEffort: null, planModeEnabled: true } },
        },
      });
      return {};
    },
  ],
};

export const UnrestorableDraft: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('could not be restored');
    await expect(canvas.queryByRole('button', { name: 'Discard draft' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Reset saved draft' }));
    await waitFor(() => expect(canvas.queryByRole('alert')).not.toBeInTheDocument());
    await expect(
      canvas.queryByRole('button', { name: 'Reset saved draft' })
    ).not.toBeInTheDocument();
    await expect(canvas.getByRole('textbox')).toHaveValue('');
  },
  args: { projectId: 'preview-corrupt-draft' },
  loaders: [
    async () => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(
          WORKSPACE_DRAFT_DATABASE_NAME,
          WORKSPACE_DRAFT_DATABASE_VERSION
        );
        request.onupgradeneeded = () =>
          request.result.createObjectStore(WORKSPACE_DRAFT_STORE_NAME);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(WORKSPACE_DRAFT_STORE_NAME, 'readwrite');
          transaction
            .objectStore(WORKSPACE_DRAFT_STORE_NAME)
            .put({ schemaVersion: 999, attachments: 'incompatible' }, 'preview-corrupt-draft');
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => {
            database.close();
            reject(transaction.error);
          };
        };
      });
      return {};
    },
  ],
};

export const RestoredDraftNarrow: Story = {
  ...RestoredDraft,
  args: { ...RestoredDraft.args, compact: true },
};

export const SubmissionError: Story = {
  args: {
    projectId: 'preview-request-error',
    creationError: 'Repository is unavailable. Check its location and try again.',
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByRole('textbox');
    const launch = canvas.getByRole('button', { name: /^Launch$/ });
    await waitFor(() => expect(launch).toBeEnabled());
    await userEvent.clear(input);
    await userEvent.type(input, 'Keep these instructions while I fix the repository.');
    await userEvent.click(launch);
    await expect(await canvas.findByRole('alert')).toHaveTextContent('Repository is unavailable');
    await expect(canvas.getByRole('textbox')).toHaveValue(
      'Keep these instructions while I fix the repository.'
    );
  },
};
export const SubmissionErrorNarrow: Story = {
  ...SubmissionError,
  args: { ...SubmissionError.args, compact: true },
};

export const PeriodicSubmissionSuccess: Story = {
  args: { projectId: 'preview-periodic-success', startCollapsed: true },
  loaders: [
    async () => {
      await saveWorkspaceCreationDraft('preview-periodic-success', {
        ...createWorkspaceCreationDraft(),
        mode: 'PERIODIC_TASK',
        cadence: 'EVERY_FIVE_MINUTES',
        prompt: 'Retained periodic review',
      });
      return {};
    },
  ],
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'New workspace' }));
    await expect(await canvas.findByRole('textbox')).toHaveValue('Retained periodic review');
    const launch = canvas.getByRole('button', { name: 'Create and run' });
    await waitFor(() => expect(launch).toBeEnabled());
    await userEvent.click(launch);
    // This close uses onCancel, which only runs after periodic success cleanup.
    await expect(await canvas.findByRole('button', { name: 'New workspace' })).toBeVisible();
    await expect(getWorkspaceCreationDraftSnapshot('preview-periodic-success').draft).toBeNull();
    await expect(readPersistedDraft('preview-periodic-success')).resolves.toBeUndefined();
    await userEvent.click(canvas.getByRole('button', { name: 'New workspace' }));
    await expect(await canvas.findByRole('textbox')).toHaveValue('');
    // Pending ownership must also be released so another task can launch.
    await waitFor(() => expect(canvas.getByRole('button', { name: /^Launch$/ })).toBeEnabled());
  },
};

export const CancelRestoredDraft: Story = {
  ...RestoredDraft,
  args: { ...RestoredDraft.args, startCollapsed: true },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'New workspace' }));
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    await expect(canvas.getByRole('textbox')).not.toHaveValue('');
    await expect(canvas.getByText('setup-notes.txt')).toBeInTheDocument();
    // Prove the fixture is on disk before testing deletion, not only in memory.
    await expect(readPersistedDraft('preview-restored-draft')).resolves.toMatchObject({
      prompt: expect.stringContaining('Investigate'),
      attachments: [{ name: 'setup-notes.txt' }],
      launchSelection: { drafts: { CODEX: { planModeEnabled: true } } },
    });
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel' }));
    await waitFor(async () => {
      await expect(readPersistedDraft('preview-restored-draft')).resolves.toBeUndefined();
    });
    await userEvent.click(await canvas.findByRole('button', { name: 'New workspace' }));
    await expect(await canvas.findByRole('textbox')).toHaveValue('');
    await expect(canvas.queryByText('setup-notes.txt')).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: 'Workspace settings' }));
    const settings = within(canvasElement.ownerDocument.body).getByRole('dialog', {
      name: 'Workspace settings',
    });
    await waitFor(() =>
      expect(within(settings).getByRole('button', { name: 'Planning: Off' })).toBeVisible()
    );
    await waitFor(() => expect(canvas.getByRole('button', { name: /^Launch$/ })).toBeEnabled());
  },
};

export const EventAuthoring: Story = {
  args: { purpose: 'event-agent', projectId: 'preview-event-authoring' },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const instructions = await canvas.findByRole('textbox');
    await expect(instructions).toHaveProperty(
      'value',
      expect.stringContaining('propose_automation')
    );
    await waitFor(() => expect(instructions).toBeEnabled());
    await expect(
      canvas.queryByRole('button', { name: 'Choose launch mode' })
    ).not.toBeInTheDocument();
    await userEvent.clear(instructions);
    await userEvent.type(
      instructions,
      'Propose an event-triggered automation to review labeled issues.'
    );
    await expect(instructions).toHaveValue(
      'Propose an event-triggered automation to review labeled issues.'
    );
  },
};
