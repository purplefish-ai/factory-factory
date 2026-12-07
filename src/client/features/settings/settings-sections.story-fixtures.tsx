import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { fn } from 'storybook/test';
import type { QueryStateQuery } from '@/client/components/query-state';
import {
  STORY_TRPC_PENDING,
  StoryTrpcProvider,
  type StoryTrpcHandlers,
} from '@/client/testing/storybook-trpc';
import type { FactoryConfig } from '@/shared/schemas/factory-config.schema';

/** A loaded query for a view story. */
export function loadedStoryQuery<TData>(data: TData): QueryStateQuery<TData> {
  return { data, error: null, isFetching: false, refetch: fn() };
}

/** A query still waiting for its first answer. */
export function loadingStoryQuery(): QueryStateQuery<never> {
  return { data: undefined, error: null, isFetching: true, refetch: fn() };
}

/** A query whose first read failed with `message`. */
export function failedStoryQuery(message: string): QueryStateQuery<never> {
  return { data: undefined, error: { message }, isFetching: false, refetch: fn() };
}

export const onRequest = fn<(path: string, input: unknown) => void>();

/** Shared by every `settings-sections.*.stories.tsx` file, which repeat its title. */
export const settingsSectionsMeta = {
  parameters: { layout: 'padded' },
  tags: ['autodocs'],
  beforeEach: () => {
    onRequest.mockClear();
    // Settings save failures share one toast id; start each story without an
    // earlier story's toast so a new failure shows a fresh toast.
    toast.dismiss();
  },
};
const defaultSettings = {
  playSoundOnComplete: true,
  childWorkspacesEnabled: true,
  turnLimitMinutes: null as number | null,
  ticketDispatchPrompt: null as string | null,
  preferredIde: 'cursor',
  customIdeCommand: null as string | null,
  newProjectDirectory: null as string | null,
  defaultSessionProvider: 'CLAUDE',
  defaultClaudeModel: 'sonnet',
  defaultCodexModel: 'default',
  defaultClaudeReasoningEffort: null,
  defaultCodexReasoningEffort: null,
  defaultWorkspacePermissions: 'STRICT',
  automationPermissions: 'RELAXED',
  ratchetEnabled: false,
  ratchetReplyToPrComments: true,
  ratchetReviewTriggerMode: 'CHANGES_REQUESTED',
  appearanceColorScheme: 'factory',
  appearanceBackgroundColor: null as string | null,
  appearanceForegroundColor: null as string | null,
  appearanceFontScale: 100,
  appearanceFontSans: null as string | null,
  appearanceFontMono: null as string | null,
};

// Stateful handlers keep these interactive examples independent of a running backend.
export function SettingsStoryProvider({
  children,
  settings: initialSettings = {},
  loading = false,
  refreshDelayMs = 0,
  failRequests = [],
  pendingRequests = [],
  factoryConfig = null,
}: {
  children: ReactNode;
  settings?: Partial<typeof defaultSettings>;
  loading?: boolean;
  refreshDelayMs?: number;
  failRequests?: string[];
  /** Paths that never answer, to show saving states. */
  pendingRequests?: string[];
  factoryConfig?: FactoryConfig | null;
}) {
  const [handlers] = useState(() => {
    let settings = { ...defaultSettings, ...initialSettings };
    const responses: StoryTrpcHandlers = {
      'claudeAccounts.list': () => [],
      'codexAccounts.list': () => [],
      'userSettings.get': () =>
        refreshDelayMs > 0
          ? new Promise((resolve) => setTimeout(() => resolve(settings), refreshDelayMs))
          : settings,
      'userSettings.update': (input) => {
        settings = { ...settings, ...(typeof input === 'object' ? input : {}) };
        return settings;
      },
      'userSettings.testCustomCommand': () => ({ success: true }),
      'userSettings.getProviderOptions': () => ({
        CLAUDE: {
          source: 'cli',
          models: [
            { value: 'default', label: 'Default — Opus 4.8 (1M)' },
            { value: 'claude-fable-5[1m]', label: 'Fable 5' },
            { value: 'sonnet', label: 'Sonnet 5' },
          ],
          efforts: [{ value: 'medium', label: 'Medium' }],
        },
        CODEX: {
          source: 'fallback',
          models: [
            { value: 'default', label: 'Default' },
            { value: 'gpt-test', label: 'Test Codex Model' },
          ],
          efforts: [{ value: 'medium', label: 'Medium' }],
        },
      }),
      'admin.checkCLIHealth': (input) => {
        const fresh =
          typeof input === 'object' &&
          input !== null &&
          'forceRefresh' in input &&
          input.forceRefresh === true;
        return {
          claude: { isInstalled: true, isAuthenticated: fresh },
          codex: { isInstalled: true, isAuthenticated: fresh },
          github: { isInstalled: true, isAuthenticated: fresh },
          allHealthy: fresh,
        };
      },
      'admin.downloadLogFile': () => 'Sample server log',
      'workspace.getFactoryConfig': () => factoryConfig,
    };
    const paths = new Set([...Object.keys(responses), ...failRequests]);
    return Object.fromEntries(
      [...paths].map((path) => [
        path,
        (input: unknown) => {
          if (loading || pendingRequests.includes(path)) {
            return STORY_TRPC_PENDING;
          }
          if (failRequests.includes(path)) {
            throw new Error(`Request rejected: ${path}`);
          }
          return responses[path]?.(input);
        },
      ])
    );
  });
  return (
    <StoryTrpcProvider handlers={handlers} onRequest={onRequest}>
      {/* Toasts render in the app Toaster that .storybook/preview.ts mounts. */}
      <div className="mx-auto w-full max-w-3xl">{children}</div>
    </StoryTrpcProvider>
  );
}
