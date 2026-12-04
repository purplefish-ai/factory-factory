import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { invalidateProject } from '@/client/data/project-cache';
import { patchCachedProject } from '@/client/data/project-queries';
import { trpc } from '@/client/data/trpc';
import { runInBackground } from '@/client/lib/background-task';
import { IssueProvider } from '@/shared/core/enums';
import type { IssueTrackerConfig } from '@/shared/schemas/issue-tracker-config.schema';

/**
 * A project's issue provider and Linear connection. A provider choice shows
 * at once and is saved in the background; the display returns to the
 * project's saved provider only after every outstanding choice settles and
 * the project refetches.
 */
export function useIssueTracking(projectId: string, currentProvider: string) {
  const utils = trpc.useUtils();
  const [optimisticProvider, setOptimisticProvider] = useState<string | null>(null);
  const providerGeneration = useRef(0);
  const pendingProviderSaves = useRef(0);
  const updateProvider = trpc.project.update.useMutation({ meta: { errorToast: false } });
  const updateProject = trpc.project.update.useMutation({
    onSuccess: () => {
      toast.success('Issue tracking settings saved');
      runInBackground(invalidateProject(utils, projectId));
    },
    onError: (error) =>
      toast.error("Couldn't save issue tracking settings.", { description: error.message }),
  });
  const validateAndList = trpc.linear.validateKeyAndListTeams.useMutation({
    meta: { errorToast: false },
  });

  const resyncProvider = async () => {
    // Refetch after every outstanding write settles, including an older request finishing last.
    if (pendingProviderSaves.current !== 0) {
      return;
    }
    const generation = providerGeneration.current;
    await invalidateProject(utils, projectId);
    // A new choice made during the refetch still owns the optimistic display.
    if (generation === providerGeneration.current && pendingProviderSaves.current === 0) {
      setOptimisticProvider(null);
    }
  };

  const changeProvider = async (value: IssueProvider) => {
    const generation = ++providerGeneration.current;
    pendingProviderSaves.current += 1;
    setOptimisticProvider(value);
    try {
      const saved = await updateProvider.mutateAsync({
        id: projectId,
        issueProvider: value,
      });
      // Keep the last confirmed provider even if the following refetch fails.
      patchCachedProject(utils, saved.id, { issueProvider: saved.issueProvider });
    } catch (error) {
      if (generation === providerGeneration.current) {
        setOptimisticProvider(null);
        toast.error("Couldn't save issue tracking settings.", {
          description: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    } finally {
      pendingProviderSaves.current -= 1;
      await resyncProvider();
    }
  };

  return {
    provider: optimisticProvider ?? currentProvider,
    changeProvider: (value: IssueProvider) => {
      runInBackground(changeProvider(value), "Couldn't update issue tracking.");
    },
    isSavingProvider: updateProvider.isPending,
    /** Saves a validated Linear connection; rejects after reporting a failure. */
    saveLinear: async (config: IssueTrackerConfig) => {
      await updateProject.mutateAsync({
        id: projectId,
        issueProvider: IssueProvider.LINEAR,
        issueTrackerConfig: config,
      });
    },
    isSavingLinear: updateProject.isPending,
    /** Checks a Linear API key and lists its teams; the caller reports failures. */
    validateLinearKey: (apiKey: string) => validateAndList.mutateAsync({ apiKey }),
    isValidatingLinearKey: validateAndList.isPending,
  };
}

export type LinearKeyValidation = Awaited<
  ReturnType<ReturnType<typeof useIssueTracking>['validateLinearKey']>
>;
