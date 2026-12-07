import type { TRPCClientErrorLike } from '@trpc/client';
import { getMutationKey } from '@trpc/react-query';
import type { UseTRPCQueryResult } from '@trpc/react-query/shared';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { createPatchRollback, useOptimisticConfigPatch } from '@/client/data/optimistic-patch';
import { QUERY_RETRY, STALE_TIME_MS } from '@/client/data/query-options';
import { type AppRouter, trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';

/**
 * The only place that reads and writes the `userSettings.get` cache and runs
 * `userSettings.update`, and the only reader of `userSettings.getProviderOptions`. `factory/query-owner` keeps other files on these
 * hooks, so every settings control shares one cache strategy
 * (`useOptimisticConfigPatch` in `./optimistic-patch.ts`):
 *
 * - Writes run one at a time, in the order they were made (one mutation scope).
 * - Each write patches the cache before the request, so a control shows its
 *   new value immediately; a failure restores the fields it patched (a newer
 *   pending write of the same field inherits the value to restore) and shows
 *   one error toast.
 * - When the last pending write settles, the saved settings are committed and
 *   refetched, so the page converges on the server's values.
 */

export type UserSettings = inferRouterOutputs<AppRouter>['userSettings']['get'];
export type UserSettingsPatch = inferRouterInputs<AppRouter>['userSettings']['update'];

export const SAVE_SETTINGS_ERROR = "Couldn't save settings.";

interface UserSettingsQueryOptions {
  enabled?: boolean;
  staleTime?: number;
}

/** The user's settings. Pass `enabled` or `staleTime` when a reader needs them. */
export function useUserSettings(
  options?: UserSettingsQueryOptions
): UseTRPCQueryResult<UserSettings, TRPCClientErrorLike<AppRouter>> {
  return trpc.userSettings.get.useQuery(undefined, options);
}

export type ProviderOptions = inferRouterOutputs<AppRouter>['userSettings']['getProviderOptions'];
type ProviderOptionsInput = inferRouterInputs<AppRouter>['userSettings']['getProviderOptions'];

interface ProviderOptionsQueryOptions {
  enabled?: boolean;
  refetchOnWindowFocus?: boolean;
  refetchInterval?: (query: { state: { data: ProviderOptions | undefined } }) => number | false;
}

/**
 * The provider model catalog, optionally for one provider account. Each attempt
 * runs discovery, so a failure is not retried automatically; readers retry
 * from their UI or their next poll.
 */
export function useProviderOptions(
  input?: ProviderOptionsInput,
  options?: ProviderOptionsQueryOptions
): UseTRPCQueryResult<ProviderOptions, TRPCClientErrorLike<AppRouter>> {
  return trpc.userSettings.getProviderOptions.useQuery(input, {
    ...options,
    // Live model discovery starts provider processes, so every reader shares one freshness window.
    staleTime: STALE_TIME_MS.external,
    retry: QUERY_RETRY.costlyRead,
  });
}

const rollback = createPatchRollback<UserSettings>();

/** Settings other caches derive from, refreshed after each saved write that changes them. */
const IDE_FIELDS = ['preferredIde', 'customIdeCommand'] as const;

/**
 * Saves a partial settings update. Controls bound to `useUserSettings` data
 * flip immediately; `isSaving(field)` is true while a write of that field is
 * pending anywhere in the app.
 */
export function useUpdateUserSettings() {
  const utils = trpc.useUtils();
  const { mutationOptions, isSaving } = useOptimisticConfigPatch<UserSettings, UserSettingsPatch>({
    mutationKey: getMutationKey(trpc.userSettings.update),
    scopeId: 'user-settings',
    cache: {
      cancel: () => utils.userSettings.get.cancel(),
      getData: () => utils.userSettings.get.getData(),
      setData: (updater) => utils.userSettings.get.setData(undefined, updater),
      invalidate: () => utils.userSettings.get.invalidate(),
    },
    rollback,
    visible: (patch) => patch,
    saveError: { title: SAVE_SETTINGS_ERROR, id: SAVE_SETTINGS_ERROR },
    refreshError: "Couldn't refresh settings.",
    onSuccess: (patch) => {
      if (IDE_FIELDS.some((field) => patch[field] !== undefined)) {
        runInBackground(utils.workspace.getAvailableIdes.invalidate(), "Couldn't refresh IDEs.");
      }
    },
  });
  const mutation = trpc.userSettings.update.useMutation(mutationOptions);
  return { ...mutation, isSaving };
}
