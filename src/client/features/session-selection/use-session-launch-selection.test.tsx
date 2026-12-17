// @vitest-environment jsdom
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionLaunchOptions } from '@/shared/session-launch';
import type { SessionLaunchSelectionSnapshot } from './launch-selection-snapshot';
import {
  useSessionLaunchSelection,
  useSessionLaunchSelectionState,
  type SessionLaunchDefaults,
} from './use-session-launch-selection';

const mocks = vi.hoisted(() => ({
  settings: undefined as SessionLaunchDefaults | undefined,
  launchQuery: vi.fn(),
  catalogQuery: vi.fn(),
  claudeAccounts: [
    { id: 'claude-native-default', label: 'Native default', authenticated: true, enabled: true },
    { id: 'claude-work', label: 'Claude work', authenticated: true, enabled: true },
  ],
  accounts: [
    { id: 'native', label: 'Personal', authenticated: true, enabled: true },
    { id: 'work', label: 'Work', authenticated: true, enabled: true },
  ],
  launches: new Map<string, SessionLaunchOptions | undefined>(),
  launchPlaceholders: new Map<string, SessionLaunchOptions>(),
  launchQueryOptions: undefined as
    | {
        placeholderData?: (
          previous?: SessionLaunchOptions,
          previousQuery?: { queryKey: unknown }
        ) => SessionLaunchOptions | undefined;
      }
    | undefined,
  launchErrors: new Map<string, Error>(),
  refetchLaunch: vi.fn().mockResolvedValue({}),
  settingsError: null as Error | null,
  refetchSettings: vi.fn().mockResolvedValue({}),
  catalogs: new Map<
    string,
    {
      CLAUDE: { models: { value: string; label: string }[] };
      CODEX: { models: { value: string; label: string }[] };
    }
  >(),
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    claudeAccounts: {
      list: {
        useQuery: (_input: undefined, options: { enabled: boolean }) => ({
          data: options.enabled ? mocks.claudeAccounts : undefined,
        }),
      },
    },
    codexAccounts: { list: { useQuery: () => ({ data: mocks.accounts }) } },
    session: {
      getLaunchOptions: {
        useQuery: (
          input: {
            provider: 'CLAUDE' | 'CODEX';
            model?: string;
            codexAccountId?: string;
            claudeAccountId?: string;
          },
          options: typeof mocks.launchQueryOptions
        ) => {
          mocks.launchQuery(input);
          mocks.launchQueryOptions = options;
          const key = `${input.provider}:${input.model}:${input.codexAccountId ?? input.claudeAccountId ?? 'auto'}`;
          const placeholder = mocks.launchPlaceholders.get(key);
          if (placeholder) {
            return { data: placeholder, isPlaceholderData: true, refetch: mocks.refetchLaunch };
          }
          return {
            data: mocks.launches.has(key)
              ? mocks.launches.get(key)
              : {
                  provider: input.provider,
                  model: input.model ?? 'native',
                  reasoning: { options: [] },
                  planMode: { supported: false, selected: false },
                },
            error: mocks.launchErrors.get(key),
            refetch: mocks.refetchLaunch,
          };
        },
      },
    },
    userSettings: {
      get: {
        useQuery: () => ({
          data: mocks.settings,
          error: mocks.settingsError,
          refetch: mocks.refetchSettings,
        }),
      },
      getProviderOptions: {
        useQuery: (input?: { codexAccountId?: string; claudeAccountId?: string }) => {
          mocks.catalogQuery(input);
          const catalog = mocks.catalogs.get(
            input?.codexAccountId ?? input?.claudeAccountId ?? 'auto'
          );
          return { data: catalog, isLoading: !catalog };
        },
      },
    },
  },
}));
const roots: Root[] = [];
afterEach(() => {
  roots.splice(0).forEach((root) => flushSync(() => root.unmount()));
  mocks.launches.clear();
  mocks.launchPlaceholders.clear();
  mocks.launchErrors.clear();
  mocks.catalogs.clear();
});
const defaults: SessionLaunchDefaults = {
  defaultSessionProvider: 'CODEX',
  defaultCodexModel: 'saved-sol',
  defaultClaudeModel: 'saved-sonnet',
};
// Model the workspace store: edits synchronously update the current snapshot,
// and clearing it starts a new draft generation.
function mountDraft<T>(
  useSelection: (
    key: string,
    settings: SessionLaunchDefaults | undefined,
    draft: Parameters<typeof useSessionLaunchSelectionState>[2]
  ) => T,
  seed?: SessionLaunchDefaults,
  initialSnapshot?: SessionLaunchSelectionSnapshot
) {
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  let scopeKey = 'workspace-a';
  let settings = seed;
  let generation = 0;
  let snapshot = initialSnapshot;
  let result: T;
  function Harness() {
    result = useSelection(`${scopeKey}/${generation}`, settings, {
      snapshot,
      onChange: (update) => {
        snapshot = update(snapshot);
        root.render(createElement(Harness));
      },
    });
    return null;
  }
  function render(
    key = scopeKey,
    nextSettings = settings,
    restore?: SessionLaunchSelectionSnapshot
  ) {
    if (key !== scopeKey || restore) {
      snapshot = restore;
    }
    scopeKey = key;
    settings = nextSettings;
    flushSync(() => root.render(createElement(Harness)));
  }
  render();
  return {
    render,
    clear() {
      generation += 1;
      snapshot = undefined;
      render();
    },
    get current() {
      return result;
    },
    get snapshot() {
      return snapshot;
    },
  };
}

function mount(seed: SessionLaunchDefaults | undefined, snapshot?: SessionLaunchSelectionSnapshot) {
  return mountDraft(useSessionLaunchSelectionState, seed, snapshot);
}

function mountConnected() {
  return mountDraft((key, _settings, draft) => useSessionLaunchSelection(key, draft));
}

describe('launch selection ownership', () => {
  it('keeps explicit provider and model choices through settings refetches', () => {
    const mounted = mount(defaults);
    flushSync(() => mounted.current.onProviderChange('CLAUDE'));
    flushSync(() => mounted.current.onModelChange('chosen-opus'));
    mounted.render('workspace-a', {
      ...defaults,
      defaultSessionProvider: 'CODEX',
      defaultClaudeModel: 'new-default',
    });
    expect(mounted.current.provider).toBe('CLAUDE');
    expect(mounted.current.model).toBe('chosen-opus');
  });
  it('selects the saved model default when clicking a provider, including the current provider', () => {
    const mounted = mount(defaults);
    expect(mounted.current.model).toBe('saved-sol');
    flushSync(() => mounted.current.onModelChange('chosen-luna'));
    flushSync(() => mounted.current.onProviderChange('CLAUDE'));
    expect(mounted.current.model).toBe('saved-sonnet');
    flushSync(() => mounted.current.onModelChange('chosen-opus'));
    flushSync(() => mounted.current.onProviderChange('CODEX'));
    expect(mounted.current.model).toBe('saved-sol');
    flushSync(() => mounted.current.onProviderChange('CLAUDE'));
    expect(mounted.current.model).toBe('saved-sonnet');
    flushSync(() => mounted.current.onModelChange('chosen-opus'));
    flushSync(() => mounted.current.onProviderChange('CLAUDE'));
    expect(mounted.current.model).toBe('saved-sonnet');
  });
  it('applies a different provider and model atomically without overwriting the previous provider draft', () => {
    const mounted = mount(defaults);
    flushSync(() => mounted.current.onProviderChange('CLAUDE', 'chosen-opus'));
    expect(mounted.current.provider).toBe('CLAUDE');
    expect(mounted.current.model).toBe('chosen-opus');
    flushSync(() => mounted.current.onProviderChange('CODEX'));
    expect(mounted.current.model).toBe('saved-sol');
  });
  it('waits for saved defaults and seeds them only once per draft', () => {
    const mounted = mount(undefined);
    // Explicit undefined avoids the helper default argument.
    mounted.render('unseeded', undefined);
    expect(mounted.current.loading).toBe(true);
    mounted.render('unseeded', defaults);
    expect(mounted.current.model).toBe('saved-sol');
    mounted.render('unseeded', { ...defaults, defaultCodexModel: 'later-sol' });
    expect(mounted.current.model).toBe('saved-sol');
  });
  it('resets an in-flight draft with the latest committed saved defaults', () => {
    const mounted = mount(defaults);
    const resetAfterCreate = mounted.clear;
    flushSync(() => mounted.current.onModelChange('chosen-luna'));
    mounted.render('workspace-a', { ...defaults, defaultCodexModel: 'latest-sol' });
    resetAfterCreate();
    expect(mounted.current.model).toBe('latest-sol');
  });

  it('seeds a new workspace or reset draft from current saved defaults', () => {
    const mounted = mount(defaults);
    flushSync(() => mounted.current.onModelChange('chosen-luna'));
    const latest = {
      ...defaults,
      defaultSessionProvider: 'CLAUDE' as const,
      defaultClaudeModel: 'new-sonnet',
    };
    mounted.render('workspace-b', latest);
    expect(mounted.current.provider).toBe('CLAUDE');
    expect(mounted.current.model).toBe('new-sonnet');
    flushSync(() => mounted.current.onModelChange('opus'));
    mounted.clear();
    expect(mounted.current.model).toBe('new-sonnet');
  });
});

describe('connected launch options', () => {
  it('keeps the saved provider default alias visible while its catalog loads', () => {
    mocks.settings = { ...defaults, defaultCodexModel: 'default' };
    mocks.catalogs.clear();
    const result = mountConnected().current;
    expect(result.creationDefaults).toEqual({
      provider: 'CODEX',
      model: 'default',
      reasoningEffort: null,
      planModeEnabled: false,
    });
    expect(result.controlsProps.models).toEqual([{ value: 'default', label: 'Provider default' }]);
    expect(result.controlsProps.modelsLoading).toBe(true);
    expect(result.controlsProps.loading).toBe(false);
  });
});

it('offers a retry after saved defaults fail instead of leaving selection loading forever', () => {
  mocks.settings = undefined;
  mocks.settingsError = new Error('Connection failed');
  const mounted = mountConnected();
  expect(mounted.current.controlsProps.loading).toBe(false);
  expect(mounted.current.ready).toBe(false);
  expect(mounted.current.controlsProps.error).toBe("Couldn't load chat defaults");
  mounted.current.controlsProps.onRetry?.();
  expect(mocks.refetchSettings).toHaveBeenCalledOnce();
  mocks.settingsError = null;
  mocks.settings = defaults;
  mounted.render();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.controlsProps.error).toBeUndefined();
});

it('keeps explicit thinking and Plan drafts per provider through refetch and resets after creation', () => {
  const mounted = mount(defaults);
  flushSync(() => mounted.current.onReasoningChange('xhigh'));
  flushSync(() => mounted.current.onPlanModeChange(true));
  flushSync(() => mounted.current.onProviderChange('CLAUDE'));
  expect(mounted.current.reasoningEffort).toBeUndefined();
  expect(mounted.current.planModeEnabled).toBeUndefined();
  flushSync(() => mounted.current.onReasoningChange(null));
  flushSync(() => mounted.current.onPlanModeChange(false));
  flushSync(() => mounted.current.onProviderChange('CODEX'));
  expect(mounted.current.reasoningEffort).toBe('xhigh');
  expect(mounted.current.planModeEnabled).toBe(true);
  mounted.render('workspace-a', { ...defaults, defaultCodexReasoningEffort: 'low' });
  expect(mounted.current.reasoningEffort).toBe('xhigh');
  mounted.clear();
  expect(mounted.current.reasoningEffort).toBeUndefined();
  expect(mounted.current.planModeEnabled).toBeUndefined();
});

const solNative: SessionLaunchOptions = {
  provider: 'CODEX',
  model: 'native-sol',
  reasoning: {
    options: [
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'ultra', label: 'Ultra' },
    ],
    selected: 'high',
    defaultValue: 'medium',
  },
  planMode: { supported: true, selected: false },
};

it('freezes the effective saved level and preserves an unsupported explicit draft until Default and Plan off', () => {
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: 'high' };
  mocks.launches.set('CODEX:saved-sol:auto', solNative);
  mocks.launches.set('CODEX:luna:auto', {
    ...solNative,
    model: 'native-luna',
    reasoning: {
      options: [{ value: 'medium', label: 'Medium' }],
      defaultValue: 'medium',
      selected: 'medium',
    },
    planMode: { supported: false, selected: false },
  });
  const mounted = mountConnected();
  expect(mounted.current.controlsProps.reasoning?.value).toBe('high');
  expect(mounted.current.creationDefaults.reasoningEffort).toBe('high');
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: 'medium' };
  mounted.render();
  expect(mounted.current.controlsProps.reasoning?.value).toBe('high');
  expect(mounted.current.creationDefaults.reasoningEffort).toBe('high');
  flushSync(() => mounted.current.controlsProps.reasoning?.onChange('ultra'));
  flushSync(() => mounted.current.controlsProps.planMode?.onChange(true));
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: 'medium' };
  mounted.render();
  expect(mounted.current.creationDefaults).toEqual({
    provider: 'CODEX',
    model: 'saved-sol',
    reasoningEffort: 'ultra',
    planModeEnabled: true,
  });
  flushSync(() => mounted.current.controlsProps.onModelChange?.('luna'));
  expect(mounted.current.ready).toBe(false);
  expect(mounted.current.controlsProps.reasoning?.value).toBe('ultra');
  expect(mounted.current.controlsProps.reasoning?.invalid).toBe(true);
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CLAUDE'));
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CODEX', 'luna'));
  expect(mounted.current.controlsProps.reasoning?.value).toBe('ultra');
  flushSync(() => mounted.current.controlsProps.reasoning?.onChange(null));
  expect(mounted.current.ready).toBe(false);
  flushSync(() => mounted.current.controlsProps.planMode?.onChange(false));
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.creationDefaults.reasoningEffort).toBeNull();
});

it('keeps creation available with saved defaults while discovery is pending or failed, with retry', () => {
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: 'high' };
  mocks.launches.set('CODEX:saved-sol:auto', undefined);
  const mounted = mountConnected();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.controlsProps.reasoning?.loading).toBe(true);
  // Unconfirmed options send no inherited thinking or Plan, so the saved default applies.
  expect(mounted.current.creationDefaults).toEqual({ provider: 'CODEX', model: 'saved-sol' });
  mocks.launchErrors.set('CODEX:saved-sol:auto', new Error('Probe failed'));
  mounted.render();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.controlsProps.reasoning?.loading).toBe(false);
  expect(mounted.current.controlsProps.reasoning?.error).toContain("Couldn't load");
  flushSync(() => mounted.current.controlsProps.reasoning?.onChange('default'));
  flushSync(() => mounted.current.controlsProps.planMode?.onChange(true));
  // Explicit choices still travel when options are unavailable.
  expect(mounted.current.creationDefaults).toEqual({
    provider: 'CODEX',
    model: 'saved-sol',
    reasoningEffort: null,
    planModeEnabled: true,
  });
  mounted.clear();
  mounted.current.controlsProps.reasoning?.onRetry();
  expect(mocks.refetchLaunch).toHaveBeenCalled();
  mocks.launchErrors.delete('CODEX:saved-sol:auto');
  mocks.launches.set('CODEX:saved-sol:auto', {
    ...solNative,
    reasoning: { options: [] },
    planMode: { supported: false, selected: false },
  });
  mounted.render();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.controlsProps.reasoning?.loading).toBe(false);
  expect(mounted.current.controlsProps.reasoning?.error).toBeUndefined();
});

it('keeps the last options on screen while the next model loads without validating against them', () => {
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: 'ultra' };
  mocks.launches.set('CODEX:saved-sol:auto', solNative);
  const mounted = mountConnected();
  expect(mounted.current.creationDefaults.reasoningEffort).toBe('ultra');
  // Only the same provider and Codex account may stand in for the next model.
  const previousQuery = (input: object) => ({
    queryKey: [['session', 'getLaunchOptions'], { input, type: 'query' }],
  });
  const placeholder = mocks.launchQueryOptions?.placeholderData;
  expect(placeholder?.(solNative, previousQuery({ provider: 'CODEX', model: 'saved-sol' }))).toBe(
    solNative
  );
  expect(
    placeholder?.(
      solNative,
      previousQuery({ provider: 'CODEX', model: 'saved-sol', codexAccountId: 'work' })
    )
  ).toBeUndefined();
  expect(placeholder?.(solNative, { queryKey: ['unrecognized'] })).toBeUndefined();
  expect(
    placeholder?.(
      { ...solNative, provider: 'CLAUDE' },
      previousQuery({ provider: 'CLAUDE', model: 'saved-sonnet' })
    )
  ).toBeUndefined();
  mocks.launchPlaceholders.set('CODEX:luna:auto', solNative);
  flushSync(() => mounted.current.controlsProps.onModelChange?.('luna'));
  expect(mounted.current.controlsProps.reasoning).toMatchObject({
    loading: false,
    invalid: false,
    options: solNative.reasoning.options,
  });
  expect(mounted.current.ready).toBe(true);
  // The placeholder belongs to the previous model, so nothing inherited is sent.
  expect(mounted.current.creationDefaults).toEqual({ provider: 'CODEX', model: 'luna' });
});

// Saved Default is intent, even when the native default is a concrete advertised level.
it('keeps saved native Default visible and in the outbound payload across native refetch', () => {
  mocks.settings = { ...defaults, defaultCodexReasoningEffort: null };
  mocks.launches.set('CODEX:saved-sol:auto', solNative);
  const mounted = mountConnected();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.controlsProps.reasoning?.value).toBeNull();
  expect(mounted.current.creationDefaults.reasoningEffort).toBeNull();
  mocks.launches.set('CODEX:saved-sol:auto', {
    ...solNative,
    reasoning: { ...solNative.reasoning, defaultValue: 'high', selected: 'high' },
  });
  mounted.render();
  expect(mounted.current.controlsProps.reasoning?.value).toBeNull();
  expect(mounted.current.creationDefaults.reasoningEffort).toBeNull();
});

it('submits the displayed permission default and preserves explicit access per provider until reset', () => {
  mocks.settings = { ...defaults, defaultWorkspacePermissions: 'RELAXED' };
  mocks.launches.set('CODEX:saved-sol:auto', {
    ...solNative,
    accessMode: {
      options: [
        { value: 'workspace-write', label: 'Workspace' },
        { value: 'agent', label: 'Auto' },
        { value: 'agent-full-access', label: 'Full access' },
      ],
      selected: 'workspace-write',
    },
  });
  const mounted = mountConnected();
  expect(mounted.current.creationDefaults.accessMode).toBe('agent');
  expect(mounted.current.controlsProps.accessMode?.value).toBe('agent');
  flushSync(() => mounted.current.controlsProps.accessMode?.onChange('agent-full-access'));
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CLAUDE'));
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CODEX'));
  mocks.settings = { ...defaults, defaultWorkspacePermissions: 'STRICT' };
  mounted.render();
  expect(mounted.current.creationDefaults.accessMode).toBe('agent-full-access');
  mounted.clear();
  expect(mounted.current.creationDefaults.accessMode).toBe('workspace-write');
});

it('blocks launch when explicit access becomes unavailable after a model switch', () => {
  mocks.settings = defaults;
  mocks.launches.set('CODEX:saved-sol:auto', {
    ...solNative,
    accessMode: { options: [{ value: 'agent', label: 'Auto' }] },
  });
  const mounted = mountConnected();
  flushSync(() => mounted.current.controlsProps.accessMode?.onChange('agent'));
  flushSync(() => mounted.current.controlsProps.onModelChange?.('luna'));
  expect(mounted.current.ready).toBe(false);
  expect(mounted.current.unavailableReason).toContain('access mode');
});

it('requires an explicit permission choice when a saved strict preset is unavailable, even if native defaults grant full access', () => {
  mocks.settings = { ...defaults, defaultWorkspacePermissions: 'STRICT' };
  mocks.launches.set('CODEX:saved-sol:auto', {
    ...solNative,
    accessMode: {
      options: [{ value: 'agent-full-access', label: 'Full access' }],
      selected: 'agent-full-access',
    },
  });
  const mounted = mountConnected();
  expect(mounted.current.ready).toBe(false);
  expect(mounted.current.controlsProps.accessMode?.invalid).toBe(true);
  expect(mounted.current.creationDefaults.accessMode).toBeUndefined();
  flushSync(() => mounted.current.controlsProps.accessMode?.onChange('agent-full-access'));
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.creationDefaults.accessMode).toBe('agent-full-access');
});

it('keeps a manual Codex account choice through provider switches and resets it for a new workspace', () => {
  const mounted = mount(defaults);
  expect(mounted.current.codexAccountId).toBeUndefined();
  flushSync(() => mounted.current.onCodexAccountChange('work-account'));
  expect(mounted.current.codexAccountId).toBe('work-account');
  flushSync(() => mounted.current.onProviderChange('CLAUDE'));
  expect(mounted.current.codexAccountId).toBeUndefined();
  flushSync(() => mounted.current.onProviderChange('CODEX'));
  expect(mounted.current.codexAccountId).toBe('work-account');
  mounted.render('workspace-b');
  expect(mounted.current.codexAccountId).toBeUndefined();
});

it('uses the manual account for creation, launch options and model discovery, and clears it in Claude mode', () => {
  mocks.settings = defaults;
  mocks.launches.set('CODEX:saved-sol:auto', solNative);
  mocks.catalogs.set('auto', {
    CLAUDE: { models: [] },
    CODEX: { models: [{ value: 'native-only', label: 'Native only' }] },
  });
  mocks.catalogs.set('work', {
    CLAUDE: { models: [] },
    CODEX: { models: [{ value: 'work-only', label: 'Work only' }] },
  });
  mocks.launches.set('CODEX:saved-sol:work', {
    ...solNative,
    planMode: { supported: false, selected: false },
    accessMode: { options: [{ value: 'read-only', label: 'Read only' }] },
  });
  const mounted = mountConnected();
  expect(mounted.current.creationDefaults).not.toHaveProperty('codexAccountId');
  expect(mounted.current.controlsProps.models).toContainEqual({
    value: 'native-only',
    label: 'Native only',
  });
  expect(mounted.current.controlsProps.planMode?.supported).toBe(true);
  expect(mounted.current.controlsProps.account?.value).toBeUndefined();
  flushSync(() => mounted.current.controlsProps.account?.onChange('work'));
  expect(mounted.current.controlsProps.models).toContainEqual({
    value: 'work-only',
    label: 'Work only',
  });
  expect(mounted.current.controlsProps.models).not.toContainEqual({
    value: 'native-only',
    label: 'Native only',
  });
  expect(mounted.current.controlsProps.planMode?.supported).toBe(false);
  flushSync(() => mounted.current.controlsProps.accessMode?.onChange('read-only'));
  expect(mounted.current.creationDefaults).toMatchObject({
    provider: 'CODEX',
    codexAccountId: 'work',
    accessMode: 'read-only',
  });
  expect(mocks.launchQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ provider: 'CODEX', codexAccountId: 'work' })
  );
  expect(mocks.catalogQuery).toHaveBeenLastCalledWith({ codexAccountId: 'work' });
  mocks.launches.set('CODEX:saved-sol:work', undefined);
  mocks.launchErrors.set('CODEX:saved-sol:work', new Error('Work probe failed'));
  mounted.render();
  expect(mounted.current.ready).toBe(true);
  expect(mounted.current.creationDefaults).toEqual({
    provider: 'CODEX',
    model: 'saved-sol',
    codexAccountId: 'work',
    accessMode: 'read-only',
  });
  expect(mounted.current.controlsProps.reasoning?.error).toContain("Couldn't load");
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CLAUDE'));
  expect(mounted.current.creationDefaults).not.toHaveProperty('codexAccountId');
  expect(mounted.current.controlsProps.account?.value).toBeUndefined();
  expect(mocks.catalogQuery).toHaveBeenLastCalledWith({ claudeAuto: true });
});

describe('serializable launch selection restoration', () => {
  it('uses current defaults after a restored draft is cleared', () => {
    const mounted = mount(defaults, {
      provider: 'CLAUDE',
      defaults,
      drafts: { CLAUDE: { model: 'restored-opus', planModeEnabled: true } },
    });
    const latest = { ...defaults, defaultCodexModel: 'latest-sol' };
    mounted.render('workspace-a', latest);
    expect(mounted.current.model).toBe('restored-opus');
    mounted.clear();
    expect(mounted.current.provider).toBe('CODEX');
    expect(mounted.current.model).toBe('latest-sol');
    expect(mounted.current.planModeEnabled).toBeUndefined();
    expect(mounted.current.snapshot).toEqual({ defaults: latest, drafts: {} });
    expect(mounted.snapshot).toBeUndefined();
    mounted.render('workspace-a', defaults);
    expect(mounted.current.model).toBe('latest-sol');
  });

  it('composes same-event edits on the restored draft and clears the account on discard', () => {
    const mounted = mount(defaults, {
      provider: 'CODEX',
      drafts: { CODEX: { model: 'restored-sol', codexAccountId: 'work' } },
    });
    flushSync(() => {
      mounted.current.onModelChange('local-model');
      mounted.current.onReasoningChange(null);
    });
    mounted.render('workspace-a');
    expect(mounted.current.model).toBe('local-model');
    expect(mounted.current.reasoningEffort).toBeNull();
    expect(mounted.current.codexAccountId).toBe('work');
    mounted.clear();
    mounted.render('workspace-a');
    expect(mounted.current.model).toBe('saved-sol');
    expect(mounted.current.codexAccountId).toBeUndefined();
  });

  it('restores a distinct incoming snapshot and clears local state on project change', () => {
    const snapshot = { provider: 'CODEX' as const, drafts: {} };
    const mounted = mount(defaults, snapshot);
    flushSync(() => mounted.current.onModelChange('local-model'));
    const incoming = {
      provider: 'CLAUDE' as const,
      drafts: { CLAUDE: { model: 'incoming-opus' } },
    };
    mounted.render('workspace-a', defaults, incoming);
    expect(mounted.current.model).toBe('incoming-opus');
    mounted.render('project-b', defaults);
    expect(mounted.current.provider).toBe('CODEX');
    expect(mounted.current.model).toBe('saved-sol');
  });

  it('restores provider-specific choices and null reasoning before delayed settings arrive', () => {
    const mounted = mount(undefined, {
      provider: 'CODEX',
      drafts: {
        CLAUDE: { model: 'chosen-claude', reasoningEffort: 'high', planModeEnabled: true },
        CODEX: {
          model: 'chosen-codex',
          reasoningEffort: null,
          codexAccountId: 'work',
          accessMode: 'agent',
        },
      },
    });
    expect(mounted.current.model).toBe('chosen-codex');
    expect(mounted.current.reasoningEffort).toBeNull();
    expect(mounted.current.codexAccountId).toBe('work');
    mounted.render('workspace-a', defaults);
    expect(mounted.current.model).toBe('chosen-codex');
    flushSync(() => mounted.current.onProviderChange('CLAUDE'));
    expect(mounted.current.reasoningEffort).toBe('high');
    expect(mounted.current.planModeEnabled).toBe(true);
    expect(mounted.snapshot?.provider).toBe('CLAUDE');
    expect(mounted.snapshot?.drafts.CODEX?.reasoningEffort).toBeNull();
    mounted.render('project-b', defaults, {
      provider: 'CLAUDE',
      drafts: { CLAUDE: { model: 'project-b-model' } },
    });
    expect(mounted.current.model).toBe('project-b-model');
    expect(mounted.current.reasoningEffort).toBeUndefined();
  });
});

it('keeps the Claude account bound to launch, model discovery and its provider draft', () => {
  mocks.settings = { ...defaults, defaultSessionProvider: 'CLAUDE' };
  const mounted = mountConnected();
  expect(mounted.current.controlsProps.account?.accounts.map(({ id }) => id)).toEqual([
    'claude-native-default',
    'claude-work',
  ]);
  expect(mounted.current.creationDefaults).not.toHaveProperty('claudeAccountId');
  flushSync(() => mounted.current.controlsProps.account?.onChange('claude-work'));
  expect(mounted.current.creationDefaults).toMatchObject({
    provider: 'CLAUDE',
    claudeAccountId: 'claude-work',
  });
  expect(mocks.launchQuery).toHaveBeenLastCalledWith(
    expect.objectContaining({ provider: 'CLAUDE', claudeAccountId: 'claude-work' })
  );
  expect(mocks.catalogQuery).toHaveBeenLastCalledWith({ claudeAccountId: 'claude-work' });
  expect(mounted.current.snapshot.drafts.CLAUDE?.claudeAccountId).toBe('claude-work');
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CODEX'));
  expect(mounted.current.creationDefaults).not.toHaveProperty('claudeAccountId');
  expect(mocks.catalogQuery).toHaveBeenLastCalledWith(undefined);
  flushSync(() => mounted.current.controlsProps.onProviderChange?.('CLAUDE'));
  expect(mounted.current.creationDefaults.claudeAccountId).toBe('claude-work');
});
