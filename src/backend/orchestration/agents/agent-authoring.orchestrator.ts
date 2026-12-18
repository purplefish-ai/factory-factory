import type { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import type { AgentProposalService } from '@/backend/services/agent-definition';
import type {
  proposeAgentInputSchema,
  createAgentFromProposalSchema,
} from '@/shared/agent-proposal';
import { ProjectKind } from '@/shared/core/enums';
import {
  discoverProjectAgentSources,
  resolveProjectAgentSources,
  type AgentSourceProject,
  type AgentSourceServices,
} from './agent-sources.orchestrator';

type Services = AgentSourceServices & {
  workspaceDataService: {
    findByIdWithProject(id: string): Promise<{
      projectId: string;
      status: string;
      project: {
        kind: string;
        name: string;
        isArchived: boolean;
        githubOwner: string | null;
        githubRepo: string | null;
      };
    } | null>;
  };
  projectManagementService: {
    findById(id: string): Promise<(AgentSourceProject & { kind: string }) | null>;
  };
  agentProposalService: Pick<
    AgentProposalService,
    'get' | 'propose' | 'create' | 'update' | 'saveGitHubConnection' | 'slackGroupingCapabilities'
  >;
};
async function authoringProject(workspaceId: string, services: Services) {
  const workspace = await services.workspaceDataService.findByIdWithProject(workspaceId);
  if (!workspace) {
    throw new ApplicationError('NOT_FOUND', 'Workspace not found.');
  }
  if (
    workspace.project.isArchived ||
    workspace.status === 'ARCHIVING' ||
    workspace.status === 'ARCHIVED'
  ) {
    throw new ApplicationError('PRECONDITION_FAILED', 'Choose an active workspace and project.');
  }
  if (workspace.project.kind === ProjectKind.CHIEF_OF_STAFF) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'The Chief of Staff project has no automations. Use cos_propose_automation and name the project.'
    );
  }
  return { ...workspace.project, id: workspace.projectId };
}
/** A project the Chief of Staff names: it must exist, be active and be a code project. */
async function targetProject(projectId: string, services: Services) {
  const project = await services.projectManagementService.findById(projectId);
  if (!project) {
    throw new ApplicationError('NOT_FOUND', 'Project not found.');
  }
  if (project.isArchived || project.kind === ProjectKind.CHIEF_OF_STAFF) {
    throw new ApplicationError('PRECONDITION_FAILED', 'Choose an active code project.');
  }
  return project;
}
/** The project a stored proposal belongs to: its named target, else the workspace's own. */
function proposalProject(
  workspaceId: string,
  proposal: { targetProject: { id: string } | null },
  services: Services
) {
  return proposal.targetProject
    ? targetProject(proposal.targetProject.id, services)
    : authoringProject(workspaceId, services);
}
export function createAgentAuthoring(getServices: () => Services) {
  return {
    /** Same discovery as `sources`, for a named project instead of the caller's own. */
    async sourcesForProject(input: { projectId: string; connectionId?: string; cursor?: string }) {
      const services = getServices();
      const project = await targetProject(input.projectId, services);
      const result = await discoverProjectAgentSources(project, input, services);
      const current = await targetProject(input.projectId, services);
      if (
        current.githubOwner !== project.githubOwner ||
        current.githubRepo !== project.githubRepo
      ) {
        throw new ApplicationError('CONFLICT', 'The project sources changed.');
      }
      return {
        ...result,
        slack: {
          ...result.slack,
          grouping: services.agentProposalService.slackGroupingCapabilities(),
        },
      };
    },
    /** Drafts a proposal for a named project; the stored proposal keeps that project for good. */
    async proposeForProject(
      input: z.infer<typeof proposeAgentInputSchema> & { projectId: string }
    ) {
      const services = getServices();
      const { projectId, ...proposal } = input;
      const evidence = await resolveProjectAgentSources(
        await targetProject(projectId, services),
        proposal.specification,
        services
      );
      return services.agentProposalService.propose(
        proposal,
        evidence.sourceNames,
        evidence,
        projectId
      );
    },
    async sources(input: { workspaceId: string; connectionId?: string; cursor?: string }) {
      const services = getServices();
      const project = await authoringProject(input.workspaceId, services);
      const result = await discoverProjectAgentSources(project, input, services);
      const current = await authoringProject(input.workspaceId, services);
      if (
        current.id !== project.id ||
        current.githubOwner !== project.githubOwner ||
        current.githubRepo !== project.githubRepo ||
        current.isArchived !== project.isArchived
      ) {
        throw new ApplicationError('CONFLICT', 'The project sources changed.');
      }
      return {
        ...result,
        slack: {
          ...result.slack,
          grouping: services.agentProposalService.slackGroupingCapabilities(),
        },
      };
    },
    async propose(input: z.infer<typeof proposeAgentInputSchema>) {
      const services = getServices();
      const evidence = await resolveProjectAgentSources(
        await authoringProject(input.workspaceId, services),
        input.specification,
        services
      );
      return services.agentProposalService.propose(input, evidence.sourceNames, evidence);
    },
    async create(input: z.infer<typeof createAgentFromProposalSchema>) {
      const services = getServices();
      const proposal = await services.agentProposalService.get(input.workspaceId, input.proposalId);
      if (proposal.agentDefinitionId) {
        return services.agentProposalService.create(input, proposal.sourceNames);
      }
      const evidence = await resolveProjectAgentSources(
        await proposalProject(input.workspaceId, proposal, services),
        input.specification,
        services
      );
      return services.agentProposalService.create(input, evidence.sourceNames, evidence);
    },
    async update(input: z.infer<typeof createAgentFromProposalSchema>) {
      const services = getServices();
      const proposal = await services.agentProposalService.get(input.workspaceId, input.proposalId);
      const evidence = await resolveProjectAgentSources(
        await proposalProject(input.workspaceId, proposal, services),
        input.specification,
        services
      );
      return services.agentProposalService.update(input, evidence.sourceNames, evidence);
    },
  };
}
