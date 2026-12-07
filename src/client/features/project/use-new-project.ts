import { useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { invalidateProject, invalidateProjectLists } from '@/client/data/project-cache';
import { QUERY_RETRY } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import type { ScriptType } from '@/client/features/project/startup-script-form';
import { useDebouncedValue } from '@/client/hooks/use-debounced-value';
import { runInBackground } from '@/client/lib/background-task';

type TrpcUtils = ReturnType<typeof trpc.useUtils>;

export type GithubVisibility = 'private' | 'public';

export const FOLDER_HAS_FILES_MESSAGE =
  'That folder already has files. Choose another name or parent directory.';
export const FOLDER_IS_REPOSITORY_MESSAGE =
  'That folder is already a git repository. Use Local Path to add it as a project.';
export const GITHUB_NAME_TAKEN_MESSAGE =
  'That repository name is already taken on GitHub. Choose another name, or turn off repository creation.';

const PREVIEW_DEBOUNCE_MS = 400;

/** A repository that exists on GitHub although its project could not be created. */
export interface OrphanedRepositoryNotice {
  url: string | null;
  message: string;
}

/**
 * State and requests for the New project form: the live location preview, the
 * GitHub name check, and creation. `githubUser` is the signed-in `gh` user, or
 * null when `gh` is missing or signed out, which turns repository creation off.
 */
export function useNewProject({
  githubUser,
  isCheckingAuth,
}: {
  githubUser: string | null;
  /** While true, `githubUser` is not yet known and creating could silently skip GitHub. */
  isCheckingAuth: boolean;
}) {
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const [name, setName] = useState('');
  const [parentDir, setParentDir] = useState('');
  const [wantsRepository, setWantsRepository] = useState(true);
  const [visibility, setVisibility] = useState<GithubVisibility>('private');
  const [scriptType, setScriptType] = useState<ScriptType>('command');
  const [startupScript, setStartupScript] = useState('');
  const [error, setError] = useState('');
  const [orphaned, setOrphaned] = useState<OrphanedRepositoryNotice | null>(null);

  const trimmedName = name.trim();
  const trimmedParent = parentDir.trim();
  const debouncedName = useDebouncedValue(trimmedName, PREVIEW_DEBOUNCE_MS);
  const debouncedParent = useDebouncedValue(trimmedParent, PREVIEW_DEBOUNCE_MS);
  const settled = debouncedName === trimmedName && debouncedParent === trimmedParent;

  // The checkbox is on by default, but only when gh can actually create the repository.
  const createRepository = wantsRepository && githubUser !== null;

  const preview = trpc.project.suggestNewLocation.useQuery(
    { name: debouncedName, parentDir: debouncedParent || undefined },
    { enabled: debouncedName.length > 0, retry: QUERY_RETRY.permanentServerError }
  );
  const nameCheck = trpc.project.checkGithubRepoName.useQuery(
    { name: debouncedName },
    { enabled: createRepository && debouncedName.length > 0, retry: QUERY_RETRY.costlyRead }
  );

  const create = trpc.project.createNew.useMutation({
    onSuccess: (result, variables) => {
      if (result.status === 'registration_failed') {
        setOrphaned({ url: result.orphanedGithubRepository.url, message: result.error });
        return;
      }
      runInBackground(invalidateProjectLists(utils));
      notifyAfterCreate(result, variables.github?.visibility ?? 'private', utils);
      void navigate(`/projects/${result.project.slug}`);
    },
    onError: (err) => setError(err.message),
  });

  let blockReason: string | null = null;
  if (trimmedName && settled) {
    if (preview.error) {
      blockReason = preview.error.message;
    } else if (preview.data && !preview.data.available) {
      blockReason = preview.data.isGitRepository
        ? FOLDER_IS_REPOSITORY_MESSAGE
        : FOLDER_HAS_FILES_MESSAGE;
    } else if (createRepository && nameCheck.data?.availability === 'taken') {
      blockReason = GITHUB_NAME_TAKEN_MESSAGE;
    }
  }
  const previewReady =
    trimmedName.length > 0 && settled && preview.data !== undefined && !preview.isFetching;
  // A taken GitHub name is only known once the check answers; a failed check allows creation.
  const nameCheckPending =
    createRepository &&
    (nameCheck.isFetching || (nameCheck.data === undefined && !nameCheck.error));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setOrphaned(null);
    if (!trimmedName) {
      setError('Project name is required');
      return;
    }
    const script = startupScript.trim();
    create.mutate({
      name: trimmedName,
      parentDir: trimmedParent || undefined,
      startupScriptCommand: scriptType === 'command' && script ? script : undefined,
      startupScriptPath: scriptType === 'path' && script ? script : undefined,
      github: createRepository ? { visibility } : undefined,
    });
  };

  return {
    name,
    setName,
    parentDir,
    setParentDir,
    createRepository,
    setWantsRepository,
    visibility,
    setVisibility,
    scriptType,
    setScriptType,
    startupScript,
    setStartupScript,
    error,
    orphaned,
    previewPath: previewReady ? (preview.data?.path ?? null) : null,
    usesDefaultDirectory: trimmedParent === '',
    blockReason,
    canSubmit:
      previewReady &&
      !isCheckingAuth &&
      !nameCheckPending &&
      blockReason === null &&
      !create.isPending,
    isSubmitting: create.isPending,
    onSubmit: submit,
  };
}

type CreateResult = Extract<
  ReturnType<typeof trpc.project.createNew.useMutation>['data'],
  { status: 'created' }
>;

/** Notices that outlive the form: a failed GitHub step, and a placeholder git author. */
function notifyAfterCreate(
  result: CreateResult,
  visibility: GithubVisibility,
  utils: TrpcUtils
): void {
  if (result.github.status === 'failed') {
    const projectId = result.project.id;
    toast.warning(
      `Project created. Couldn't create the GitHub repository: ${result.github.reason}`,
      {
        duration: Number.POSITIVE_INFINITY,
        closeButton: true,
        action: {
          label: 'Publish to GitHub',
          onClick: () => runInBackground(publishToGithub(utils, projectId, visibility)),
        },
      }
    );
  }
  if (result.usedFallbackIdentity) {
    toast.info(
      'The first commit used a placeholder author because git has no name or email set. Set user.name and user.email to use yours.'
    );
  }
}

async function publishToGithub(
  utils: TrpcUtils,
  projectId: string,
  visibility: GithubVisibility
): Promise<void> {
  try {
    const { url } = await utils.client.project.publishToGithub.mutate({ projectId, visibility });
    // The project now has a GitHub owner and name; reviews and branch links read them.
    runInBackground(invalidateProject(utils, projectId));
    toast.success(url ? `Published to GitHub: ${url}` : 'Published to GitHub');
  } catch (err) {
    toast.error(`Couldn't publish to GitHub. ${err instanceof Error ? err.message : 'Try again.'}`);
  }
}
