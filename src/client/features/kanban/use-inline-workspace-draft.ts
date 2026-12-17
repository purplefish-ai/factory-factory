import { useCallback, useEffect } from 'react';
import { useSessionLaunchSelection } from '@/client/features/session-selection';
import { useWorkspaceCreationDraft } from './use-workspace-creation-draft';
import { useWorkspaceCreationSubmission } from './use-workspace-creation-submission';
import type { WorkspaceCreationDraft } from './workspace-creation-draft-storage';

function ratchetSettings(draft: WorkspaceCreationDraft, defaultEnabled: boolean | undefined) {
  return {
    ratchetEnabled: draft.ratchetInitialized ? draft.ratchetEnabled : (defaultEnabled ?? false),
    ratchetInitialized: draft.ratchetInitialized || defaultEnabled !== undefined,
  };
}

/** Bind editor setters to a project, including asynchronous attachment work. */
export function useInlineWorkspaceDraft(
  projectId: string,
  defaultRatchetEnabled: boolean | undefined,
  draftId = projectId,
  initialPrompt = ''
) {
  const recovery = useWorkspaceCreationDraft(draftId, true, initialPrompt);
  const { draft, updateDraft, hasDraft } = recovery;
  const { isPending } = useWorkspaceCreationSubmission(draftId);
  const { ratchetEnabled } = ratchetSettings(draft, defaultRatchetEnabled);
  // Passive defaults must preserve the submitted revision until the request finishes.
  useEffect(() => {
    if (
      !isPending &&
      hasDraft &&
      !draft.ratchetInitialized &&
      defaultRatchetEnabled !== undefined
    ) {
      updateDraft({ ratchetEnabled: defaultRatchetEnabled, ratchetInitialized: true });
    }
  }, [isPending, hasDraft, draft.ratchetInitialized, defaultRatchetEnabled, updateDraft]);
  const launchSelection = useSessionLaunchSelection(`${draftId}/${recovery.generation}`, {
    snapshot: draft.launchSelection,
    onChange: (update) =>
      updateDraft((previous) => ({
        launchSelection: update(previous.launchSelection),
        ...ratchetSettings(previous, defaultRatchetEnabled),
      })),
  });
  const snapshot = launchSelection.snapshot;
  const setField = useCallback(
    <
      K extends
        | 'prompt'
        | 'attachments'
        | 'ratchetEnabled'
        | 'mode'
        | 'cadence'
        | 'scheduledTime'
        | 'runOnCreate',
    >(
      key: K,
      value:
        | WorkspaceCreationDraft[K]
        | ((previous: WorkspaceCreationDraft[K]) => WorkspaceCreationDraft[K])
    ) => {
      updateDraft((previous) => ({
        ...ratchetSettings(previous, defaultRatchetEnabled),
        ...(key === 'ratchetEnabled' && { ratchetInitialized: true }),
        launchSelection: previous.launchSelection ?? snapshot,
        [key]: typeof value === 'function' ? value(previous[key]) : value,
      }));
    },
    [updateDraft, defaultRatchetEnabled, snapshot]
  );
  return {
    ...recovery,
    launchSelection,
    ratchetEnabled,
    setInitialPrompt: useCallback((value: string) => setField('prompt', value), [setField]),
    setAttachments: useCallback(
      (
        value:
          | WorkspaceCreationDraft['attachments']
          | ((
              previous: WorkspaceCreationDraft['attachments']
            ) => WorkspaceCreationDraft['attachments'])
      ) => setField('attachments', value),
      [setField]
    ),
    setRatchetEnabled: (value: boolean) => setField('ratchetEnabled', value),
    setMode: (value: WorkspaceCreationDraft['mode']) => setField('mode', value),
    setCadence: (value: WorkspaceCreationDraft['cadence']) => setField('cadence', value),
    setRunOnCreate: (value: boolean) => setField('runOnCreate', value),
    setScheduledTime: (value: string) => setField('scheduledTime', value),
  };
}
