import { useState } from 'react';
import { z } from 'zod';
import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { useProviderOptions, useUserSettings } from '@/client/data/user-settings-queries';
import { useClaudeAccounts } from '@/client/features/claude-accounts';
import { useCodexAccounts } from '@/client/features/codex-accounts';
import type { ChatModelOption, ChatProvider } from '@/shared/chat-capabilities';
import type { SessionLaunchSettings } from '@/shared/session-launch';
import { getEffectiveLaunchOptions } from './launch-options-state';
import {
  sessionLaunchSelectionSnapshotSchema,
  type SessionLaunchSelectionSnapshot,
} from './launch-selection-snapshot';
import type { SessionLaunchControlsProps } from './session-launch-controls';

export type SessionLaunchDefaults = NonNullable<SessionLaunchSelectionSnapshot['defaults']>;
type ProviderDraft = NonNullable<SessionLaunchSelectionSnapshot['drafts'][ChatProvider]>;

interface LaunchDraft {
  snapshot?: SessionLaunchSelectionSnapshot;
  onChange: (
    update: (current?: SessionLaunchSelectionSnapshot) => SessionLaunchSelectionSnapshot
  ) => void;
}

/** Freeze saved defaults once per draft. The workspace draft owns all edits. */
export function useSessionLaunchSelectionState(
  scopeKey: string,
  settings: SessionLaunchDefaults | undefined,
  { snapshot, onChange }: LaunchDraft
) {
  const seed = () => ({
    scopeKey,
    defaults: sessionLaunchSelectionSnapshotSchema.shape.defaults.parse(settings),
  });
  const [initial, setInitial] = useState(seed);
  let defaults = initial.defaults;
  if (initial.scopeKey !== scopeKey || (!defaults && settings)) {
    const next = seed();
    setInitial(next);
    defaults = next.defaults;
  }
  const state: SessionLaunchSelectionSnapshot = {
    ...snapshot,
    defaults: snapshot?.defaults ?? defaults,
    drafts: snapshot?.drafts ?? {},
  };
  const provider = state.provider ?? state.defaults?.defaultSessionProvider ?? null;
  const draft = provider ? state.drafts[provider] : undefined;
  const model =
    draft?.model ??
    (provider === 'CODEX' ? state.defaults?.defaultCodexModel : state.defaults?.defaultClaudeModel);
  const savedReasoningEffort =
    provider === 'CODEX'
      ? state.defaults?.defaultCodexReasoningEffort
      : state.defaults?.defaultClaudeReasoningEffort;
  // Bind an edit to the provider that rendered its control. Read the latest
  // draft inside the update so edits made in the same event compose.
  const updateDraft = (patch: ProviderDraft, nextProvider?: ChatProvider) => {
    const selected = nextProvider ?? provider;
    if (!selected) {
      return;
    }
    onChange((current) => {
      const previous = current ?? state;
      return {
        provider: nextProvider ?? previous.provider,
        defaults: previous.defaults ?? state.defaults,
        drafts: { ...previous.drafts, [selected]: { ...previous.drafts[selected], ...patch } },
      };
    });
  };
  return {
    snapshot: state,
    provider,
    model,
    claudeAccountId: provider === 'CLAUDE' ? draft?.claudeAccountId : undefined,
    onClaudeAccountChange: (claudeAccountId: string | undefined) =>
      updateDraft({ claudeAccountId }),
    codexAccountId: provider === 'CODEX' ? draft?.codexAccountId : undefined,
    onCodexAccountChange: (codexAccountId: string | undefined) => updateDraft({ codexAccountId }),
    savedReasoningEffort,
    savedAccessPreset: state.defaults?.defaultWorkspacePermissions,
    reasoningEffort: draft?.reasoningEffort,
    planModeEnabled: draft?.planModeEnabled,
    accessMode: draft?.accessMode,
    loading: !state.defaults,
    defaults: state.defaults,
    onProviderChange: (next: ChatProvider, model?: string) => updateDraft({ model }, next),
    onModelChange: (model: string) => updateDraft({ model }),
    onReasoningChange: (reasoningEffort: string | null) => updateDraft({ reasoningEffort }),
    onAccessModeChange: (accessMode: string) => updateDraft({ accessMode }),
    onPlanModeChange: (planModeEnabled: boolean) => updateDraft({ planModeEnabled }),
  };
}

export interface SessionLaunchSelection {
  ready: boolean;
  controlsProps: SessionLaunchControlsProps;
  unavailableReason?: string;
  creationDefaults: SessionLaunchSettings & {
    provider?: ChatProvider;
    model?: string;
    claudeAccountId?: string;
    codexAccountId?: string;
  };
  snapshot: SessionLaunchSelectionSnapshot;
}

function getModels(
  provider: ChatProvider | null,
  model: string | undefined,
  catalog: Partial<Record<ChatProvider, { models: readonly ChatModelOption[] }>> | undefined
) {
  const options = provider ? (catalog?.[provider]?.models ?? []) : [];
  if (!model || options.some((entry) => entry.value === model)) {
    return options;
  }
  return [
    {
      value: model,
      label: provider === 'CODEX' && model === 'default' ? 'Provider default' : model,
    },
    ...options,
  ];
}
type EffectiveLaunchOptions = ReturnType<typeof getEffectiveLaunchOptions>;
/**
 * Thinking and planning options never block creation: without options
 * confirmed for the selected model, the session starts with saved defaults.
 */
function getUnavailableReason(
  defaultsLoading: boolean,
  error: string | undefined,
  confirmed: EffectiveLaunchOptions | undefined
) {
  if (error) {
    return error;
  }
  if (defaultsLoading) {
    return 'Loading chat defaults';
  }
  if (confirmed?.invalidReasoning) {
    return 'Choose a supported thinking level or Default';
  }
  if (confirmed?.invalidAccess) {
    return 'Choose a supported access mode';
  }
  if (confirmed?.invalidPlan) {
    return 'Turn Plan off because this model does not support it';
  }
  return undefined;
}

/**
 * Confirmed options produce the full launch payload. Otherwise only explicit
 * choices are sent, and the server applies saved defaults to the rest.
 */
function getLaunchSettings(
  selection: Pick<
    ReturnType<typeof useSessionLaunchSelectionState>,
    'accessMode' | 'reasoningEffort' | 'planModeEnabled'
  >,
  confirmed: EffectiveLaunchOptions | undefined
): SessionLaunchSettings {
  if (confirmed) {
    return {
      ...(confirmed.accessMode !== undefined ? { accessMode: confirmed.accessMode } : {}),
      reasoningEffort: confirmed.reasoningEffort ?? null,
      planModeEnabled: confirmed.planModeEnabled,
    };
  }
  const { accessMode, reasoningEffort, planModeEnabled } = selection;
  return {
    ...(accessMode !== undefined ? { accessMode } : {}),
    ...(reasoningEffort !== undefined
      ? { reasoningEffort: reasoningEffort === 'default' ? null : reasoningEffort }
      : {}),
    ...(planModeEnabled !== undefined ? { planModeEnabled } : {}),
  };
}

// tRPC query keys are [path, { input, type }].
const launchQueryKeySchema = z.tuple([
  z.unknown(),
  z.object({
    input: z.object({
      claudeAccountId: z.string().optional(),
      codexAccountId: z.string().optional(),
    }),
  }),
]);
type AccountInput = Pick<ProviderDraft, 'claudeAccountId' | 'codexAccountId'>;

function matchesLaunchAccount(queryKey: unknown, account: AccountInput | undefined): boolean {
  const parsed = launchQueryKeySchema.safeParse(queryKey);
  if (!parsed.success) {
    return false;
  }
  const { claudeAccountId, codexAccountId } = parsed.data[1].input;
  return claudeAccountId === account?.claudeAccountId && codexAccountId === account?.codexAccountId;
}

function useNativeLaunchOptions(
  provider: ChatProvider | null,
  model: string | undefined,
  enabled: boolean,
  account?: AccountInput
) {
  const query = trpc.session.getLaunchOptions.useQuery(
    {
      provider: provider ?? 'CLAUDE',
      model,
      ...account,
    },
    {
      enabled: enabled && provider !== null,
      staleTime: STALE_TIME_MS.background,
      retry: QUERY_RETRY.costlyRead,
      // Keep showing the last options while another model's cached options
      // load within the same profile. Access and Plan can differ between accounts.
      placeholderData: (previous, previousQuery) =>
        previous?.provider === provider && matchesLaunchAccount(previousQuery?.queryKey, account)
          ? previous
          : undefined,
    }
  );
  // The query is keyed by input; confirmed native IDs may differ from requested aliases.
  const native = query.data?.provider === provider ? query.data : undefined;
  const error = !native && query.error ? "Couldn't load thinking and planning options" : undefined;
  return {
    native,
    /** Options discovered for the selected model, not a placeholder from the last one. */
    confirmed: native !== undefined && !query.isPlaceholderData,
    error,
    loading: !(native || error),
    retry: () => {
      void query.refetch();
    },
  };
}

function useAccountControl(
  selection: ReturnType<typeof useSessionLaunchSelectionState>
): SessionLaunchControlsProps['account'] {
  const codex = useCodexAccounts({
    enabled: selection.provider === 'CODEX',
  });
  const claude = useClaudeAccounts({
    enabled: selection.provider === 'CLAUDE',
  });
  const isClaude = selection.provider === 'CLAUDE';
  const accounts = isClaude ? claude.data : codex.data;
  const value = isClaude ? selection.claudeAccountId : selection.codexAccountId;
  if (!selection.provider || !accounts || (accounts.length <= 1 && !value)) {
    return undefined;
  }
  return {
    accounts,
    value,
    onChange: isClaude ? selection.onClaudeAccountChange : selection.onCodexAccountChange,
  };
}

function getAccountInput({
  claudeAccountId,
  codexAccountId,
}: AccountInput): AccountInput | undefined {
  if (claudeAccountId) {
    return { claudeAccountId };
  }
  return codexAccountId ? { codexAccountId } : undefined;
}
export function useSessionLaunchSelection(
  scopeKey: string,
  draft: LaunchDraft
): SessionLaunchSelection {
  const { data: settings, error: settingsError, refetch: refetchSettings } = useUserSettings();
  const selection = useSessionLaunchSelectionState(scopeKey, settings, draft);
  const accountInput = getAccountInput(selection);
  const {
    data: catalog,
    isLoading: modelsLoading,
    error: catalogError,
    refetch: refetchCatalog,
  } = useProviderOptions(
    selection.provider === 'CLAUDE' && !selection.claudeAccountId
      ? { claudeAuto: true }
      : accountInput
  );
  const account = useAccountControl(selection);
  const error = !settings && settingsError ? "Couldn't load chat defaults" : undefined;
  const loading = selection.loading && !error;
  const discovery = useNativeLaunchOptions(
    selection.provider,
    selection.model,
    !selection.loading && !error,
    accountInput
  );
  const effective = getEffectiveLaunchOptions(selection, discovery.native);
  const confirmed = discovery.confirmed ? effective : undefined;
  const unavailableReason = getUnavailableReason(selection.loading, error, confirmed);
  const ready = !unavailableReason;
  const models = getModels(selection.provider, selection.model, catalog);
  const controlsProps: SessionLaunchControlsProps = {
    provider: selection.provider,
    model: selection.model,
    models,
    providerOptions: {
      CLAUDE: {
        defaultModel: selection.defaults?.defaultClaudeModel,
        models: getModels(
          'CLAUDE',
          selection.provider === 'CLAUDE'
            ? selection.model
            : selection.defaults?.defaultClaudeModel,
          catalog
        ),
      },
      CODEX: {
        defaultModel: selection.defaults?.defaultCodexModel,
        models: getModels(
          'CODEX',
          selection.provider === 'CODEX' ? selection.model : selection.defaults?.defaultCodexModel,
          catalog
        ),
      },
    },
    loading,
    error,
    onRetry: () => {
      void refetchSettings();
    },
    modelsLoading,
    // Cached models stay usable when only a refetch failed.
    modelsError: catalog ? undefined : catalogError?.message,
    onRetryModels: () => {
      void refetchCatalog();
    },
    onProviderChange: selection.onProviderChange,
    onModelChange: selection.onModelChange,
    label: 'New conversation provider and model',
    account,
    ready,
    unavailableReason,
    ...getConfigurationControls(selection, discovery, effective, confirmed),
  };
  return {
    snapshot: selection.snapshot,
    ready,
    controlsProps,
    unavailableReason,
    creationDefaults: {
      provider: selection.provider ?? undefined,
      model: selection.model,
      ...accountInput,
      ...getLaunchSettings(selection, confirmed),
    },
  };
}

function getConfigurationControls(
  selection: ReturnType<typeof useSessionLaunchSelectionState>,
  discovery: ReturnType<typeof useNativeLaunchOptions>,
  effective: EffectiveLaunchOptions,
  confirmed: EffectiveLaunchOptions | undefined
): Pick<SessionLaunchControlsProps, 'reasoning' | 'accessMode' | 'planMode'> {
  const { native, error: nativeError, loading: nativeLoading } = discovery;
  return {
    reasoning: selection.provider
      ? {
          value: effective.reasoningEffort,
          options: native?.reasoning.options ?? [],
          defaultValue: native?.reasoning.defaultValue,
          loading: nativeLoading,
          error: nativeError,
          invalid: confirmed?.invalidReasoning ?? false,
          onChange: selection.onReasoningChange,
          onRetry: discovery.retry,
        }
      : undefined,
    accessMode: selection.provider
      ? {
          value: effective.accessMode,
          options: native?.accessMode?.options ?? [],
          loading: nativeLoading,
          invalid: confirmed?.invalidAccess ?? false,
          onChange: selection.onAccessModeChange,
        }
      : undefined,
    planMode: selection.provider
      ? {
          enabled: effective.planModeEnabled,
          supported: native?.planMode.supported ?? false,
          loading: nativeLoading,
          error: nativeError,
          onChange: selection.onPlanModeChange,
        }
      : undefined,
  };
}
