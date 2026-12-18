import { createChiefOfStaffMcpGrants } from '@/backend/lib/chief-of-staff-mcp-grant';
import { createWorkspacePrMcpGrants } from '@/backend/lib/workspace-pr-mcp-grant';
import { ProjectKind } from '@/shared/core/enums';

type Runtime = {
  sessionId: string;
  workspaceId: string;
  incarnationId: string;
  isActive(): boolean;
};
type Grant = { token: string; environment: Record<string, string>; revoke(): void };

export interface WorkspaceMcpGrantServices {
  acpRuntimeManager: {
    configureWorkspaceMcpGrant(prepare: (runtime: Runtime) => Promise<Grant | null>): void;
  };
  slackThread: { prepareMcpGrant(runtime: Runtime): Promise<Grant | null> };
  widgetSpike?: { prepareMcpGrant(runtime: Runtime, sharedToken?: string): Grant };
  workspaceDataService: { findById(id: string): Promise<{ projectId: string } | null> };
  projectManagementService: { findById(id: string): Promise<{ kind: string } | null> };
  createLogger(name: string): { warn(message: string, context?: Record<string, unknown>): void };
}

/**
 * Composes the runtime-scoped grants every agent runtime's workspace MCP server
 * receives: Slack thread, widget and PR tools for every runtime, and the
 * cross-project Chief of Staff tools only for runtimes in that project. One
 * token is shared, so the MCP server sends a single Authorization header.
 */
export function configureWorkspaceMcpGrants(services: WorkspaceMcpGrantServices) {
  const workspacePrMcpGrants = createWorkspacePrMcpGrants();
  const chiefOfStaffMcpGrants = createChiefOfStaffMcpGrants();
  const logger = () => services.createLogger('app-context');

  const isChiefOfStaffWorkspace = async (workspaceId: string): Promise<boolean> => {
    try {
      const workspace = await services.workspaceDataService.findById(workspaceId);
      const project = workspace
        ? await services.projectManagementService.findById(workspace.projectId)
        : null;
      return project?.kind === ProjectKind.CHIEF_OF_STAFF;
    } catch {
      // Fail closed: without the lookup the runtime starts with ordinary tools.
      logger().warn('Chief of Staff grant lookup failed', { workspaceId });
      return false;
    }
  };

  services.acpRuntimeManager.configureWorkspaceMcpGrant(async (runtime) => {
    const slackGrant = await services.slackThread.prepareMcpGrant(runtime).catch(() => {
      logger().warn('Slack thread MCP grant lookup failed', { sessionId: runtime.sessionId });
      return null;
    });
    let widgetGrant: Grant | undefined;
    let prGrant: Grant | undefined;
    try {
      widgetGrant = services.widgetSpike?.prepareMcpGrant(runtime, slackGrant?.token);
      const pr = workspacePrMcpGrants.prepare(runtime, widgetGrant?.token ?? slackGrant?.token);
      prGrant = pr;
      const cos = (await isChiefOfStaffWorkspace(runtime.workspaceId))
        ? chiefOfStaffMcpGrants.prepare(runtime, pr.token)
        : undefined;
      return {
        token: pr.token,
        environment: {
          ...slackGrant?.environment,
          ...widgetGrant?.environment,
          ...pr.environment,
          ...cos?.environment,
        },
        revoke: () => {
          cos?.revoke();
          pr.revoke();
          widgetGrant?.revoke();
          slackGrant?.revoke();
        },
      };
    } catch (error) {
      prGrant?.revoke();
      widgetGrant?.revoke();
      slackGrant?.revoke();
      throw error;
    }
  });

  return { workspacePrMcpGrants, chiefOfStaffMcpGrants };
}
