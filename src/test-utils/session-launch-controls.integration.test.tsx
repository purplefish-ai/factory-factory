// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { getQueryKey } from '@trpc/react-query';
import { observable } from '@trpc/server/observable';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { InlineWorkspaceForm } from '@/client/features/kanban/inline-workspace-form';
import { useInlineWorkspaceDraft } from '@/client/features/kanban/use-inline-workspace-draft';
import {
  clearWorkspaceCreationDraft,
  getWorkspaceCreationDraftSnapshot,
  loadWorkspaceCreationDraft,
} from '@/client/features/kanban/workspace-creation-draft-storage';
import { SessionLaunchControls } from '@/client/features/session-selection';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ChatProvider } from '@/shared/chat-capabilities';
import type { SessionLaunchOptions } from '@/shared/session-launch';
import { waitForReact } from '@/test-utils/react-act';

const inputSchema = z.object({
  provider: z.enum(['CLAUDE', 'CODEX']),
  model: z.string().optional(),
  codexAccountId: z.string().optional(),
});
const roots: Root[] = [];
const clients: QueryClient[] = [];
beforeEach(async () => {
  // Each case starts a separate task; production remounts intentionally retain it.
  await loadWorkspaceCreationDraft('project').catch(() => undefined);
  const draft = getWorkspaceCreationDraftSnapshot('project').draft;
  if (draft) {
    await clearWorkspaceCreationDraft('project', draft.revision).catch(() => undefined);
  }
  // Radix tooltip content measures its trigger when focus returns after menu selection.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
    configurable: true,
    writable: true,
    value: true,
  });
});
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(() => root.unmount());
  }
  clients.splice(0).forEach((client) => client.clear());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
/**
 * Submits the selection's launch settings, as the create-workspace form does. New chats in an
 * existing workspace do not use these controls; their defaults are tested with
 * useSessionCollectionCommands.
 */
function NativeLaunchHarness() {
  const { launchSelection: selection, discardDraft } = useInlineWorkspaceDraft(
    'project',
    undefined
  );
  const create = trpc.session.createAndStartSession.useMutation({
    onSuccess: () => {
      void discardDraft().catch(() => undefined);
    },
  });
  const submit = (extra: { name: string; initialMessage?: string }) =>
    create.mutate({
      workspaceId: 'workspace',
      workflow: 'followup',
      ...selection.creationDefaults,
      ...extra,
      initialPrompt: '',
    });
  return (
    <>
      <SessionLaunchControls {...selection.controlsProps} />
      <button
        type="button"
        disabled={!selection.ready}
        title={selection.unavailableReason}
        onClick={() => submit({ name: 'Chat 1' })}
      >
        Submit launch
      </button>
      <button
        type="button"
        disabled={!selection.ready}
        onClick={() => submit({ name: 'Review', initialMessage: 'Review this' })}
      >
        Submit launch with message
      </button>
    </>
  );
}
function fixture(provider: ChatProvider, model: string): SessionLaunchOptions {
  const levels =
    provider === 'CLAUDE'
      ? ['default', 'high', 'max']
      : model === 'luna'
        ? ['low', 'high']
        : ['low', 'high', 'ultra'];
  return {
    provider,
    model: `confirmed-${model}`,
    reasoning: {
      options: levels.map((value) => ({
        value,
        label: value.slice(0, 1).toUpperCase() + value.slice(1),
      })),
      selected: provider === 'CLAUDE' ? 'default' : 'high',
      defaultValue: provider === 'CLAUDE' ? 'default' : 'low',
    },
    planMode: { supported: true, selected: false },
  };
}
interface ProbeFixtures {
  failed: Set<string>;
  deferred: Set<string>;
  /** Held probes take the options to send; held paths send their usual response. */
  pending: Map<string, (value?: SessionLaunchOptions) => void>;
  settings: {
    defaultCodexReasoningEffort: string | null;
    defaultClaudeReasoningEffort: string | null;
  };
}
function respondToProbe(
  raw: unknown,
  state: ProbeFixtures,
  respond: (data: unknown) => void,
  reject: (error: Error) => void
) {
  const input = inputSchema.parse(raw);
  const key = `${input.provider}:${input.model}${input.codexAccountId ? `:${input.codexAccountId}` : ''}`;
  if (state.failed.has(key)) {
    reject(new Error('Native discovery failed'));
    return;
  }
  if (state.deferred.has(key)) {
    state.pending.set(key, respond);
    return;
  }
  const value = fixture(input.provider, input.model ?? 'default');
  const saved =
    input.provider === 'CODEX'
      ? state.settings.defaultCodexReasoningEffort
      : state.settings.defaultClaudeReasoningEffort;
  if (saved && value.reasoning.options.some((option) => option.value === saved)) {
    value.reasoning.selected = saved;
  }
  respond(value);
}

function renderLaunch(inline = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const requests: Array<{ path: string; input: unknown }> = [];
  const pending = new Map<string, (value?: SessionLaunchOptions) => void>();
  const deferred = new Set<string>();
  const failed = new Set<string>();
  const settings = {
    defaultSessionProvider: 'CODEX',
    defaultCodexModel: 'sol',
    defaultClaudeModel: 'sonnet',
    defaultCodexReasoningEffort: 'high' as string | null,
    defaultClaudeReasoningEffort: null,
    ratchetEnabled: false,
  };
  const client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            requests.push({ path: op.path, input: op.input });
            const respond = (data: unknown) => {
              observer.next({ result: { data } });
              observer.complete();
            };
            if (op.path === 'session.getLaunchOptions') {
              respondToProbe(op.input, { failed, deferred, pending, settings }, respond, (error) =>
                observer.error(TRPCClientError.from(error))
              );
              return;
            }
            const responses: Record<string, unknown> = {
              'userSettings.get': settings,
              'claudeAccounts.list': [
                {
                  id: 'claude-native-default',
                  label: 'Native default',
                  authenticated: false,
                  enabled: false,
                  kind: 'NATIVE_DEFAULT',
                  email: null,
                },
                {
                  id: 'claude-work',
                  label: 'Claude work',
                  authenticated: true,
                  enabled: true,
                  kind: 'MANAGED',
                  email: 'work@example.test',
                },
              ].map((account) => ({
                ...account,
                usage: {
                  provider: 'CLAUDE',
                  status: 'unavailable',
                  updatedAt: '2026-12-07T12:00:00Z',
                  windows: [],
                },
              })),
              'codexAccounts.list': ['personal', 'work'].map((id) => ({
                id,
                label: id === 'work' ? 'Work account' : 'Personal',
                kind: 'MANAGED',
                enabled: true,
                authenticated: true,
                email: null,
                planType: null,
                usage: {
                  provider: 'CODEX',
                  status: 'unavailable',
                  updatedAt: '2026-10-29T12:00:00Z',
                  windows: [],
                },
              })),
              'userSettings.getProviderOptions': {
                CODEX: {
                  models: [
                    { value: 'sol', label: '6 Sol' },
                    { value: 'luna', label: '6 Luna' },
                    { value: 'slow', label: 'Slow model' },
                  ],
                },
                CLAUDE: {
                  models: [
                    { value: 'sonnet', label: 'Sonnet' },
                    { value: 'opus', label: 'Opus' },
                  ],
                },
              },
              'session.createAndStartSession': { id: 'created' },
              'project.listSlashCommands': { commands: [] },
              'project.listAllFiles': { files: [] },
              'workspace.listForProject': { workspaces: [], reviewCount: 0 },
              'workspace.create': {
                id: 'created-workspace',
                projectId: 'project',
                name: 'Created',
                status: 'NEW',
                createdAt: new Date(),
                mode: 'STANDARD',
                ratchetEnabled: false,
              },
            };
            if (deferred.has(op.path)) {
              pending.set(op.path, () => respond(responses[op.path]));
              return;
            }
            respond(responses[op.path] ?? {});
          }),
    ],
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const child: ReactNode = inline ? (
    <InlineWorkspaceForm
      projectId="project"
      existingNames={[]}
      onCreated={vi.fn()}
      onCancel={vi.fn()}
    />
  ) : (
    <NativeLaunchHarness />
  );
  const render = () =>
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <trpc.Provider client={client} queryClient={queryClient}>
            <TooltipProvider>{child}</TooltipProvider>
          </trpc.Provider>
        </QueryClientProvider>
      )
    );
  return { container, requests, pending, deferred, failed, queryClient, settings, render };
}
function button(label: string) {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.getAttribute('aria-label') === label || item.textContent === label
  );
}
async function open(label: string) {
  const trigger = button(label);
  expect(trigger).toBeDefined();
  await act(() =>
    trigger?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
  );
}
async function choose(label: string) {
  const item = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (option) => option.textContent === label
  );
  expect(item).toBeDefined();
  await act(() => {
    item?.focus();
    item?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
  });
}
function providerItem(name: string) {
  const item = [
    ...document.body.querySelectorAll<HTMLElement>('[role="menuitem"][aria-haspopup="menu"]'),
  ].find((option) => option.textContent?.startsWith(name));
  expect(item).toBeDefined();
  return item!;
}
async function chooseProviderDefault(name: string) {
  await act(() => providerItem(name).click());
}
async function openModels(name: string) {
  await act(() => {
    const item = providerItem(name);
    item.focus();
    item.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
  });
}
/**
 * Launch is enabled before discovery settles, so also wait for the controls to load.
 * Discovery starts only after saved defaults render, in a later task than the one
 * that enables launch.
 */
async function ready(submit = 'Submit launch') {
  await waitForReact(() => {
    expect(button(submit)?.disabled).toBe(false);
    expect(document.body.querySelector('[aria-busy="true"]')).toBeNull();
  });
}

describe('real launch controls and tRPC payloads', () => {
  it.each([
    { provider: 'CODEX', effort: 'Ultra', raw: 'ultra' },
    { provider: 'CLAUDE', effort: 'Max', raw: 'max' },
  ] as const)(
    'submits selected thinking and Plan for $provider launches with and without a message',
    async ({ provider, effort, raw }) => {
      const view = renderLaunch();
      await view.render();
      await ready();
      if (provider === 'CLAUDE') {
        await open('New conversation provider and model: Codex · 6 Sol');
        await chooseProviderDefault('Claude');
        await ready();
      }
      await open(provider === 'CLAUDE' ? 'Thinking level: Default' : 'Thinking level: High');
      await choose(effort);
      await act(() => button('Planning: Off')?.click());
      await act(() => button('Submit launch with message')?.click());
      await waitForReact(() =>
        expect(
          view.requests.some((request) => request.path === 'session.createAndStartSession')
        ).toBe(true)
      );
      expect(
        view.requests
          .filter((request) => request.path === 'session.createAndStartSession')
          .map((request) => request.input)
      ).toEqual([
        expect.objectContaining({
          provider,
          model: provider === 'CLAUDE' ? 'sonnet' : 'sol',
          reasoningEffort: raw,
          planModeEnabled: true,
        }),
      ]);
      await ready();
      expect(button('Thinking level: High')).toBeDefined();
      await act(() => button('Submit launch')?.click());
      await waitForReact(() =>
        expect(
          view.requests.filter((request) => request.path === 'session.createAndStartSession')
        ).toHaveLength(2)
      );
      expect(
        view.requests.filter((request) => request.path === 'session.createAndStartSession')[1]
          ?.input
      ).toMatchObject({
        provider: 'CODEX',
        model: 'sol',
        reasoningEffort: 'high',
        planModeEnabled: false,
      });
    }
  );
  it('keeps the visible inherited level stable through saved-default and native-query refetches', async () => {
    const view = renderLaunch();
    await view.render();
    await ready();
    await act(() => {
      view.settings.defaultCodexReasoningEffort = 'low';
      view.queryClient.setQueryData(getQueryKey(trpc.userSettings.get, undefined, 'query'), {
        ...view.settings,
      });
    });
    await act(async () => {
      await view.queryClient.invalidateQueries({
        queryKey: getQueryKey(
          trpc.session.getLaunchOptions,
          { provider: 'CODEX', model: 'sol' },
          'query'
        ),
      });
    });
    expect(button('Thinking level: High')).toBeDefined();
    await act(() => button('Submit launch')?.click());
    await waitForReact(() =>
      expect(
        view.requests.some((request) => request.path === 'session.createAndStartSession')
      ).toBe(true)
    );
    expect(
      view.requests.find((request) => request.path === 'session.createAndStartSession')?.input
    ).toMatchObject({ reasoningEffort: 'high', planModeEnabled: false });
  });
  it('submits saved Default as null rather than pinning the concrete native default', async () => {
    const view = renderLaunch();
    view.settings.defaultCodexReasoningEffort = null;
    await view.render();
    await ready();
    expect(button('Thinking level: Default')).toBeDefined();
    await act(() => button('Submit launch')?.click());
    await waitForReact(() =>
      expect(
        view.requests.some((request) => request.path === 'session.createAndStartSession')
      ).toBe(true)
    );
    expect(
      view.requests.find((request) => request.path === 'session.createAndStartSession')?.input
    ).toMatchObject({ provider: 'CODEX', reasoningEffort: null, planModeEnabled: false });
  });
  it('keeps Ultra visible but blocks an incompatible model until Default is selected', async () => {
    const view = renderLaunch();
    await view.render();
    await ready();
    await open('Thinking level: High');
    await choose('Ultra');
    await open('New conversation provider and model: Codex · 6 Sol');
    await openModels('Codex');
    await choose('6 Luna');
    await waitForReact(() =>
      expect(button('Thinking level: ultra')?.getAttribute('aria-invalid')).toBe('true')
    );
    expect(button('Submit launch')?.disabled).toBe(true);
    expect(button('Submit launch')?.title).toContain('Choose a supported thinking');
    await open('New conversation provider and model: Codex · 6 Luna');
    await chooseProviderDefault('Claude');
    await ready();
    await open('New conversation provider and model: Claude · Sonnet');
    await openModels('Codex');
    await choose('6 Luna');
    await waitForReact(() =>
      expect(button('Thinking level: ultra')?.getAttribute('aria-invalid')).toBe('true')
    );
    await open('Thinking level: ultra');
    await choose('Default');
    await ready();
    await act(() => button('Submit launch')?.click());
    await waitForReact(() =>
      expect(
        view.requests.some((request) => request.path === 'session.createAndStartSession')
      ).toBe(true)
    );
    expect(
      view.requests.find((request) => request.path === 'session.createAndStartSession')?.input
    ).toMatchObject({
      provider: 'CODEX',
      model: 'luna',
      reasoningEffort: null,
      planModeEnabled: false,
    });
  });
  it('ignores a delayed previous-model discovery after switching providers', async () => {
    const view = renderLaunch();
    view.deferred.add('CODEX:slow');
    await view.render();
    await ready();
    await open('New conversation provider and model: Codex · 6 Sol');
    await openModels('Codex');
    await choose('Slow model');
    await waitForReact(() => expect(view.pending.has('CODEX:slow')).toBe(true));
    // Pending thinking options never block launch; saved defaults apply.
    expect(button('Submit launch')?.disabled).toBe(false);
    await open('New conversation provider and model: Codex · Slow model');
    await chooseProviderDefault('Claude');
    await ready();
    await act(() => view.pending.get('CODEX:slow')?.(fixture('CODEX', 'slow')));
    expect(button('New conversation provider and model: Claude · Sonnet')).toBeDefined();
    expect(button('Thinking level: Default')).toBeDefined();
  });
  it('retries failed native discovery without freezing provider/model selection', async () => {
    const view = renderLaunch();
    view.failed.add('CODEX:luna');
    await view.render();
    await ready();
    await open('New conversation provider and model: Codex · 6 Sol');
    await openModels('Codex');
    await choose('6 Luna');
    await waitForReact(() => expect(button('Thinking level: Unavailable')).toBeDefined());
    // A failed probe offers Retry without blocking launch.
    expect(button('Submit launch')?.disabled).toBe(false);
    expect(button('New conversation provider and model: Codex · 6 Luna')?.disabled).toBe(false);
    await open('Thinking level: Unavailable');
    const retry = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === 'Retry thinking options'
    );
    view.failed.delete('CODEX:luna');
    await act(() => retry?.click());
    await ready();
    expect(
      view.requests.filter(
        (request) =>
          request.path === 'session.getLaunchOptions' &&
          JSON.stringify(request.input).includes('luna')
      )
    ).toHaveLength(2);
  });
  it('launches a workspace with another provider and its nested model in one menu visit', async () => {
    const view = renderLaunch(true);
    // Hold Opus options until launch is enabled, so that order runs every time.
    view.deferred.add('CLAUDE:opus');
    await view.render();
    await ready('Launch');
    await open('New conversation provider and model: Codex · 6 Sol');
    await openModels('Claude');
    expect(button('New conversation provider and model: Codex · 6 Sol')).toBeDefined();
    await choose('Opus');
    await waitForReact(() => expect(button('Launch')?.disabled).toBe(false));
    expect(button('Thinking level: Default')?.getAttribute('aria-busy')).toBe('true');
    view.deferred.delete('CLAUDE:opus');
    await act(() => view.pending.get('CLAUDE:opus')?.(fixture('CLAUDE', 'opus')));
    // Until Opus options are confirmed, launch sends only explicit choices.
    await ready('Launch');
    expect(button('New conversation provider and model: Claude · Opus')).toBeDefined();
    await act(() => button('Launch')?.click());
    await waitForReact(() =>
      expect(view.requests.some((request) => request.path === 'workspace.create')).toBe(true)
    );
    expect(
      view.requests.find((request) => request.path === 'workspace.create')?.input
    ).toMatchObject({
      provider: 'CLAUDE',
      model: 'opus',
      reasoningEffort: null,
      planModeEnabled: false,
    });
  });
  it('sends the selected thinking and Plan from the actual inline workspace composer', async () => {
    const view = renderLaunch(true);
    // Hold thinking options until launch is enabled, so that order runs every time.
    view.deferred.add('CODEX:sol');
    await view.render();
    await waitForReact(() => expect(button('Launch')?.disabled).toBe(false));
    expect(button('Thinking level: Loading…')).toBeDefined();
    view.deferred.delete('CODEX:sol');
    await act(() => view.pending.get('CODEX:sol')?.(fixture('CODEX', 'sol')));
    await ready('Launch');
    await open('Thinking level: High');
    await choose('Ultra');
    // Let the dropdown restore focus before opening another dismissible surface.
    await waitForReact(() => expect(document.activeElement).toBe(button('Thinking level: Ultra')));
    await act(() => button('Workspace settings')?.click());
    expect(button('Planning: Off')).toBeDefined();
    await act(() => button('Planning: Off')?.click());
    await act(() => button('Workspace settings')?.click());
    await act(() => button('Launch')?.click());
    await waitForReact(() =>
      expect(view.requests.some((request) => request.path === 'workspace.create')).toBe(true)
    );
    expect(
      view.requests.find((request) => request.path === 'workspace.create')?.input
    ).toMatchObject({
      type: 'MANUAL',
      provider: 'CODEX',
      model: 'sol',
      reasoningEffort: 'ultra',
      planModeEnabled: true,
    });
  });
});

it('sends a manual account through the real picker, catalog, launch options and workspace payload', async () => {
  const view = renderLaunch(true);
  // Hold the account list until launch is ready, so that order runs every time.
  view.deferred.add('codexAccounts.list');
  await view.render();
  await ready('Launch');
  await act(() => button('Workspace settings')?.click());
  expect(button('Codex account: Auto')).toBeUndefined();
  view.deferred.delete('codexAccounts.list');
  await act(() => view.pending.get('codexAccounts.list')?.());
  // Accounts load after saved defaults choose Codex, independently of launch.
  await waitForReact(() => expect(button('Codex account: Auto')).toBeDefined());
  await open('Codex account: Auto');
  await choose('Work account');
  await ready('Launch');
  expect(view.requests).toContainEqual({
    path: 'userSettings.getProviderOptions',
    input: { codexAccountId: 'work' },
  });
  expect(view.requests).toContainEqual({
    path: 'session.getLaunchOptions',
    input: { provider: 'CODEX', model: 'sol', codexAccountId: 'work' },
  });
  await act(() => button('Workspace settings')?.click());
  await act(() => button('Launch')?.click());
  await waitForReact(() =>
    expect(
      view.requests.find((request) => request.path === 'workspace.create')?.input
    ).toMatchObject({ provider: 'CODEX', codexAccountId: 'work' })
  );
});

it('probes Claude Auto and sends an explicit Claude profile selected in workspace settings', async () => {
  const view = renderLaunch(true);
  view.settings.defaultSessionProvider = 'CLAUDE';
  await view.render();
  await ready('Launch');
  expect(view.requests).toContainEqual({
    path: 'session.getLaunchOptions',
    input: { provider: 'CLAUDE', model: 'sonnet' },
  });
  await act(() => button('Workspace settings')?.click());
  await waitForReact(() => expect(button('Claude account: Auto')).toBeDefined());
  await open('Claude account: Auto');
  expect(document.querySelector('[role="menuitemradio"][data-disabled]')?.textContent).toBe(
    'Native default'
  );
  await choose('Claude work');
  await ready('Launch');
  expect(view.requests).toContainEqual({
    path: 'userSettings.getProviderOptions',
    input: { claudeAccountId: 'claude-work' },
  });
  expect(view.requests).toContainEqual({
    path: 'session.getLaunchOptions',
    input: { provider: 'CLAUDE', model: 'sonnet', claudeAccountId: 'claude-work' },
  });
  await act(() => button('Workspace settings')?.click());
  await act(() => button('Launch')?.click());
  await waitForReact(() =>
    expect(
      view.requests.find((request) => request.path === 'workspace.create')?.input
    ).toMatchObject({
      provider: 'CLAUDE',
      claudeAccountId: 'claude-work',
    })
  );
});
