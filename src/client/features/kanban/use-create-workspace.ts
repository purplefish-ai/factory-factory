import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { runInBackground } from '@/client/lib/background-task';
import { setPendingWorkspace } from '@/client/lib/pending-workspace';
import { trpc } from '@/client/lib/trpc';
import {
  type CreatedWorkspace,
  seedCreatedWorkspaceDetail,
} from '@/client/lib/workspace-cache-helpers';
import {
  setProjectWorkspaceList,
  subscribeLiveWorkspaceSnapshots,
} from '@/client/lib/workspace-queries';
import {
  applyOptimisticCreate,
  type CreateWorkspaceInput,
  dropDeliveredOptimistic,
  dropOptimistic,
  optimisticWorkspaceRow,
  reconcileCreated,
} from './workspace-create-cache';

interface CreateWorkspaceOptions<TMeta> {
  /**
   * Show the launch at the head of the project list and in the pending
   * workspace store before the server answers, under a temporary ID.
   */
  optimistic?: boolean;
  /** Receives the temporary ID before the request is sent, so the caller can select it. */
  onLaunching?: (optimisticWorkspaceId: string) => void;
  /** Runs once the caches hold the workspace, even after the caller unmounts. */
  onCreated?: (workspace: CreatedWorkspace, meta: TMeta) => void;
  /** Runs once the optimistic row is gone, even after the caller unmounts. */
  onFailed?: (error: { message: string }, meta: TMeta) => void;
}

interface Request<TMeta> {
  meta: TMeta;
}

interface CreateWorkspaceContext<TMeta> {
  optimisticWorkspaceId: string | null;
  request: Request<TMeta> | null;
  /** Stops watching snapshots for the created workspace. */
  stopWatching?: () => void;
}

/** What the composer and the pending workspace route show for a failed request. */
export function workspaceCreationFailureMessage(error: { message: string }) {
  return `Couldn't create workspace. ${error.message}`;
}

function createOptimisticWorkspaceId() {
  return `optimistic-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Creates a workspace and keeps the project list, the seeded detail and the
 * pending workspace store in step with the request. `meta` is the caller's own
 * value for one request, such as its submission, handed back to its callbacks.
 */
export function useCreateWorkspace<TMeta = void>({
  optimistic = false,
  onLaunching,
  onCreated,
  onFailed,
}: CreateWorkspaceOptions<TMeta>) {
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  // Written just before `mutate`; `onMutate` copies it into the request's context
  // a microtask later, so `create` must not be called twice in one synchronous
  // block. Callers send one request at a time: the form's submission refuses a
  // second, and each click is its own task.
  const sent = useRef<Request<TMeta> | null>(null);
  const mutation = trpc.workspace.create.useMutation({
    onMutate: async (input): Promise<CreateWorkspaceContext<TMeta>> => {
      const request = sent.current;
      if (!optimistic) {
        return { optimisticWorkspaceId: null, request };
      }
      const optimisticWorkspaceId = createOptimisticWorkspaceId();
      const row = optimisticWorkspaceRow(optimisticWorkspaceId, input);
      setPendingWorkspace(optimisticWorkspaceId, { status: 'creating', name: row.name });
      onLaunching?.(optimisticWorkspaceId);
      await utils.workspace.listForProject.cancel({ projectId: input.projectId });
      // The request is not sent yet, so no row listed now is the created workspace.
      let listedIds: ReadonlySet<string> = new Set();
      setProjectWorkspaceList(queryClient, input.projectId, (list) => {
        listedIds = new Set(list?.workspaces.map((workspace) => workspace.id));
        return applyOptimisticCreate(list, row);
      });
      // A snapshot can deliver the workspace before the response does; the
      // optimistic row then goes at once instead of showing beside it.
      const stopWatching = subscribeLiveWorkspaceSnapshots(queryClient, () =>
        setProjectWorkspaceList(queryClient, input.projectId, (list) =>
          dropDeliveredOptimistic(list, row, listedIds)
        )
      );
      return { optimisticWorkspaceId, request, stopWatching };
    },
    onSuccess: (workspace, _input, context) => {
      context?.stopWatching?.();
      const optimisticWorkspaceId = context?.optimisticWorkspaceId;
      if (optimisticWorkspaceId) {
        setProjectWorkspaceList(queryClient, workspace.projectId, (list) =>
          reconcileCreated(list, workspace, optimisticWorkspaceId)
        );
      }
      seedCreatedWorkspaceDetail(queryClient, workspace);
      if (optimisticWorkspaceId) {
        setPendingWorkspace(optimisticWorkspaceId, {
          status: 'created',
          workspaceId: workspace.id,
          name: workspace.name,
        });
      }
      runInBackground(
        utils.workspace.listForProject.invalidate({ projectId: workspace.projectId })
      );
      const request = context?.request ?? sent.current;
      if (request) {
        onCreated?.(workspace, request.meta);
      }
    },
    onError: (error, input, context) => {
      context?.stopWatching?.();
      const optimisticWorkspaceId = context?.optimisticWorkspaceId;
      if (optimisticWorkspaceId) {
        setPendingWorkspace(optimisticWorkspaceId, {
          status: 'failed',
          message: workspaceCreationFailureMessage(error),
        });
        setProjectWorkspaceList(queryClient, input.projectId, (list) =>
          dropOptimistic(list, optimisticWorkspaceId)
        );
      }
      // Without a context, `onMutate` failed before recording the request.
      const request = context?.request ?? sent.current;
      if (request) {
        onFailed?.(error, request.meta);
      }
    },
  });
  const create = (input: CreateWorkspaceInput, meta: TMeta) => {
    sent.current = { meta };
    mutation.mutate(input);
  };
  return { create, isPending: mutation.isPending };
}
