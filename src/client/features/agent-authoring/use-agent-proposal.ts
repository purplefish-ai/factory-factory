import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useParams } from 'react-router';
import type { z } from 'zod';
import { invalidateSavedAgentQueries } from '@/client/data/agent-query-cache';
import { trpc } from '@/client/data/trpc';
import { ensureWorkspaceDetail } from '@/client/data/workspace-queries';
import type {
  AgentProposal,
  AgentProposalReference,
  createAgentFromProposalSchema,
} from '@/shared/agent-proposal';

export type CreateAgentFromProposalInput = z.infer<typeof createAgentFromProposalSchema>;

/**
 * One chat proposal: its latest revision, and `save`, which creates the
 * automation or saves changes to the one it created. A save refreshes the
 * reads of the project the automation belongs to (a Chief of Staff proposal's
 * target, else the authoring workspace's project, resolved first) whichever
 * project the sidebar shows, and rejects with a message for the
 * editor to show beside the draft.
 */
export function useAgentProposal(reference: AgentProposalReference) {
  const { id, slug } = useParams<{ id: string; slug: string }>();
  const input = { workspaceId: reference.workspaceId, proposalId: reference.proposalId };
  const query = trpc.automation.getProposal.useQuery(input);
  // The editor shows save failures inline beside the draft.
  const create = trpc.automation.create.useMutation({ meta: { errorToast: false } });
  const update = trpc.automation.update.useMutation({ meta: { errorToast: false } });
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const { refetch } = query;
  // Chat announces a newer revision than the cached one.
  useEffect(() => {
    if (reference.revision && query.data && reference.revision > query.data.revision) {
      void refetch();
    }
  }, [reference.revision, query.data, refetch]);

  const save = async (value: CreateAgentFromProposalInput): Promise<AgentProposal> => {
    // A Chief of Staff proposal belongs to its target project, not to the conversation's project.
    let projectId = query.data?.targetProject?.id;
    if (!projectId) {
      try {
        const owner = await ensureWorkspaceDetail(queryClient, utils.client, reference.workspaceId);
        if (!owner?.projectId) {
          throw new Error('Missing authoring workspace project.');
        }
        projectId = owner.projectId;
      } catch {
        throw new Error(
          "Couldn't load the authoring workspace project. Reload this proposal before saving."
        );
      }
    }
    let result: AgentProposal;
    try {
      result = await (query.data?.agentDefinitionId ? update : create).mutateAsync(value);
    } catch (error) {
      await refetch();
      throw error;
    }
    utils.automation.getProposal.setData(input, result);
    if (result.agentDefinitionId) {
      await invalidateSavedAgentQueries(utils, projectId, result.agentDefinitionId);
    }
    return result;
  };

  return {
    proposal: query.data,
    error: query.error,
    /** Links to the saved automation only inside the workspace that authored it (a target project always links). */
    projectSlug: id === reference.workspaceId ? slug : undefined,
    save,
  };
}
