import { z } from 'zod';
import type { ApplicationServices } from '@/backend/app-context';
import { IssueTrackerConfigSchema } from '@/shared/schemas/issue-tracker-config.schema';
import { linkedLinearIssueResultSchema } from '@/shared/schemas/linked-linear-issue.schema';
import { filterIssuesLinkedToActiveWorkspaces } from './issue-filter';
import { publicProcedure, router } from './trpc';

/** Look up a project's Linear config and decrypt the API key. Returns null if not configured. */
function getLinearConfig(
  cryptoService: ApplicationServices['cryptoService'],
  project: { issueTrackerConfig: unknown }
) {
  const parsed = IssueTrackerConfigSchema.safeParse(project.issueTrackerConfig);
  if (!(parsed.success && parsed.data.linear)) {
    return null;
  }
  const { linear } = parsed.data;
  return {
    apiKey: cryptoService.decrypt(linear.apiKey),
    teamId: linear.teamId,
  };
}

async function fetchLinearIssue(
  {
    cryptoService,
    linearClientService,
  }: Pick<ApplicationServices, 'cryptoService' | 'linearClientService'>,
  project: { issueTrackerConfig: unknown },
  issueId: string
) {
  const config = getLinearConfig(cryptoService, project);
  if (!config) {
    return { issue: null, error: 'Linear not configured for this project' };
  }

  try {
    const issue = await linearClientService.getIssue(config.apiKey, issueId);
    return { issue, error: null };
  } catch (err) {
    return {
      issue: null,
      error: err instanceof Error ? err.message : 'Failed to fetch Linear issue',
    };
  }
}

export const linearRouter = router({
  /** Validate a Linear API key and list accessible teams in one round-trip. */
  validateKeyAndListTeams: publicProcedure
    .input(z.object({ apiKey: z.string().min(1) }))
    .mutation(({ ctx, input }) => {
      return ctx.appContext.services.linearClientService.validateKeyAndListTeams(input.apiKey);
    }),

  /**
   * List issues assigned to the current user for a project's configured Linear
   * team, without descriptions. The Kanban board and sidebar poll it.
   */
  listIssuesForProject: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ ctx, input }) => {
      const { cryptoService, linearClientService, projectManagementService, workspaceDataService } =
        ctx.appContext.services;
      const project = await projectManagementService.findById(input.projectId);
      if (!project) {
        return { issues: [], error: 'Project not found' };
      }

      const config = getLinearConfig(cryptoService, project);
      if (!config) {
        return { issues: [], error: 'Linear not configured for this project' };
      }

      try {
        const [issues, workspaces] = await Promise.all([
          linearClientService.listMyIssues(config.apiKey, config.teamId),
          workspaceDataService.findIssueLinksByProjectId(input.projectId),
        ]);
        return {
          issues: filterIssuesLinkedToActiveWorkspaces(
            issues,
            workspaces,
            (workspace) => workspace.linearIssueId,
            (issue) => issue.id
          ),
          error: null,
        };
      } catch (err) {
        return {
          issues: [],
          error: err instanceof Error ? err.message : 'Failed to fetch Linear issues',
        };
      }
    }),

  /** Get one Linear issue, including its description. */
  getIssue: publicProcedure
    .input(z.object({ projectId: z.string(), issueId: z.string() }))
    .query(async ({ ctx, input }) => {
      const services = ctx.appContext.services;
      const project = await services.projectManagementService.findById(input.projectId);
      if (!project) {
        return { issue: null, error: 'Project not found' };
      }

      return fetchLinearIssue(services, project, input.issueId);
    }),

  /** Resolve the workspace agent's linked issue using its owning project's integration. */
  getLinkedIssue: publicProcedure
    .input(z.strictObject({ workspaceId: z.string().min(1) }))
    .output(linkedLinearIssueResultSchema)
    .query(async ({ ctx, input }) => {
      const services = ctx.appContext.services;
      const workspace = await services.workspaceDataService.findLinkedLinearIssueContext(
        input.workspaceId
      );
      if (!workspace) {
        return { status: 'workspace_not_found' };
      }
      const { linearIssueId, project } = workspace;
      if (!linearIssueId) {
        return { status: 'not_linked' };
      }

      const result = await fetchLinearIssue(services, project, linearIssueId).catch(() => null);
      if (!result) {
        return { status: 'issue_unavailable' };
      }
      const { issue } = result;
      if (!issue) {
        return { status: 'integration_error' };
      }
      if (issue.id !== linearIssueId) {
        return { status: 'issue_mismatch' };
      }
      return { status: 'found', issue };
    }),
});
