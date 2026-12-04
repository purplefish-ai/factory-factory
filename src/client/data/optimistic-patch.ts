import { type MutationKey, type QueryClient, useMutationState } from '@tanstack/react-query';
import { toast } from 'sonner';
import { runInBackground } from '@/client/lib/background-task';

/**
 * Helpers for mutations that save a partial patch of one cached object,
 * apply it optimistically, and run one at a time in a shared scope.
 * `useOptimisticConfigPatch` combines them for a tRPC mutation.
 */

function patchesField(patch: unknown, field: string): boolean {
  return typeof patch === 'object' && patch !== null && field in patch;
}

/** Variables of every pending mutation under `mutationKey`, oldest first. */
export function pendingPatches(client: QueryClient, mutationKey: MutationKey): unknown[] {
  return client
    .getMutationCache()
    .findAll({ mutationKey, status: 'pending' })
    .map((mutation) => mutation.state.variables);
}

/** `isSaving(field)`: whether any pending mutation under `mutationKey` writes `field`. */
export function useSavingFields(mutationKey: MutationKey): (field: string) => boolean {
  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (mutation) => mutation.state.variables,
  });
  return (field) => pending.some((patch) => patchesField(patch, field));
}

function isField<T extends object>(value: T, field: string): field is Extract<keyof T, string> {
  return field in value;
}

export type PatchRollback<T extends object> = ReturnType<typeof createPatchRollback<T>>;

/**
 * Remembers what each optimistic patch replaced, so a failed patch can be
 * rolled back field by field without undoing newer pending patches.
 */
export function createPatchRollback<T extends object>() {
  const replaced = new WeakMap<object, T>();
  /** The newer pending patch that also writes `field`, and what it replaced. */
  const heirOf = (newer: unknown[], field: string) => {
    const heir = newer.find((other) => patchesField(other, field));
    return {
      heir,
      heirReplaced: typeof heir === 'object' && heir !== null ? replaced.get(heir) : undefined,
    };
  };
  return {
    /** Call before applying `patch` (the mutation variables) with the value it replaces. */
    remember(patch: object, previous: T) {
      replaced.set(patch, { ...previous });
    },
    /**
     * Restores the fields `patch` changed. A field that a newer pending patch
     * also writes stays as it is; that patch inherits the value to restore,
     * so if it fails too the field returns to the last value before both.
     */
    restore(current: T, patch: object, pending: unknown[]): T {
      const previous = replaced.get(patch);
      if (!previous) {
        return current;
      }
      const next = { ...current };
      const newer = pending.slice(pending.indexOf(patch) + 1);
      for (const field of Object.keys(patch)) {
        if (!isField(previous, field)) {
          continue;
        }
        const { heir, heirReplaced } = heirOf(newer, field);
        if (heirReplaced) {
          heirReplaced[field] = previous[field];
        } else if (!heir) {
          next[field] = previous[field];
        }
      }
      return next;
    },
  };
}

/** The cached object a patch mutation writes, through its tRPC utils. */
export interface OptimisticPatchCache<TData> {
  cancel: () => Promise<unknown>;
  getData: () => TData | undefined;
  setData: (updater: (current: TData | undefined) => TData | undefined) => void;
  invalidate: () => Promise<unknown>;
}

interface OptimisticConfigPatchConfig<TData extends object, TPatch extends object> {
  /** `getMutationKey` of the mutation, so saving state and ordering span every caller. */
  mutationKey: MutationKey;
  /** One scope per cached object: its writes run one at a time, in order. */
  scopeId: string;
  cache: OptimisticPatchCache<TData>;
  /** Module-level, so every component writing the object shares it. */
  rollback: PatchRollback<TData>;
  /** What the cache shows of a patch, e.g. without a secret the object never holds. */
  visible: (patch: TPatch) => Partial<TData>;
  /** Toast for a failed write; its description is the error message. */
  saveError: { title: string; id?: string };
  /** Toast for a failed refetch after the last write. */
  refreshError: string;
  onSuccess?: (patch: TPatch) => void;
}

/**
 * Mutation options for saving a partial patch of one cached object, and
 * `isSaving(field)`. Each write patches the cache before the request, so a
 * control shows its new value immediately; a failure restores the fields it
 * patched (a newer pending write of the same field inherits the value to
 * restore) and shows one error toast. When the last pending write settles,
 * its result is committed and the object refetched, so the page converges on
 * the server's values.
 */
export function useOptimisticConfigPatch<TData extends object, TPatch extends object>({
  mutationKey,
  scopeId,
  cache,
  rollback,
  visible,
  saveError,
  refreshError,
  onSuccess,
}: OptimisticConfigPatchConfig<TData, TPatch>) {
  const isSaving: (field: Extract<keyof TPatch, string>) => boolean = useSavingFields(mutationKey);
  const mutationOptions = {
    scope: { id: scopeId },
    onMutate: async (patch: TPatch) => {
      // An older read must not overwrite the optimistic value when it lands.
      await cache.cancel();
      const previous = cache.getData();
      if (previous) {
        rollback.remember(patch, previous);
      }
      const shown = visible(patch);
      cache.setData((current) => (current ? { ...current, ...shown } : current));
    },
    onError: (
      error: { message: string },
      patch: TPatch,
      _context: unknown,
      { client }: { client: QueryClient }
    ) => {
      cache.setData((current) =>
        current ? rollback.restore(current, patch, pendingPatches(client, mutationKey)) : current
      );
      toast.error(saveError.title, { id: saveError.id, description: error.message });
    },
    onSuccess: (_data: unknown, patch: TPatch) => onSuccess?.(patch),
    onSettled: (
      data: TData | undefined,
      _error: unknown,
      _patch: TPatch,
      _context: unknown,
      { client }: { client: QueryClient }
    ) => {
      // Earlier results would hide newer optimistic values; the last write
      // returns every saved field.
      if (client.isMutating({ mutationKey }) > 1) {
        return;
      }
      if (data) {
        cache.setData(() => data);
      }
      runInBackground(cache.invalidate(), refreshError);
    },
  };
  return { mutationOptions, isSaving };
}
