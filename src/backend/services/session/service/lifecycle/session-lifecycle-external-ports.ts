import { configService } from '@/backend/services/config.service';
import { serverInstanceService } from '@/backend/services/server-instance.service';
import { getChildWorkspaceMcpServerConfig } from '@/backend/services/session/service/acp/child-workspace-mcp-server';
import { getWorkflowPermissionPreset } from '@/backend/services/session/service/config/session-workflow-permissions';
import { sessionRepository } from '@/backend/services/session/service/data/session.repository';
import { userSettingsService } from '@/backend/services/settings';
import { SessionContextService } from './session-context.service';
import type { SessionAcpEnvironmentPort } from './session-lifecycle.types';

function isWildcardHost(host: string): boolean {
  if (host === '0.0.0.0') {
    return true;
  }
  if (!host.includes(':')) {
    return false;
  }
  const urlHost = host.startsWith('[') ? host : `[${host}]`;
  return URL.canParse(`http://${urlHost}`) && new URL(`http://${urlHost}`).hostname === '[::]';
}

// Scheduled and event automations use their explicit automation permission setting.
// Adversarial review is also non-interactive but is read-only by contract
// (docs/decisions/2026-09-30-adversarial-reviews-comment-with-an-authenticated-marker.md)
// — it falls through to `defaultWorkspacePermissions`. Lifecycle startup independently
// enforces plan mode and Codex read-only execution, and its permission bridge
// denies permission escalation even if the configured preset is permissive.
export const sessionContextService = new SessionContextService({
  repository: sessionRepository,
  permissionPresetPort: {
    async getPermissionPreset(workflow, provider) {
      const settings = await userSettingsService.get();
      return getWorkflowPermissionPreset(workflow, provider, settings);
    },
  },
});

const getBackendPort = (): number =>
  serverInstanceService.getPort() ?? configService.getBackendPort();

function getBackendBaseUrl(): string {
  const host = configService.getBackendHost() ?? 'localhost';
  const connectHost = isWildcardHost(host) ? 'localhost' : host;
  const urlHost =
    connectHost.includes(':') && !connectHost.startsWith('[') ? `[${connectHost}]` : connectHost;
  return `http://${urlHost}:${getBackendPort()}`;
}

export const sessionAcpEnvironment: SessionAcpEnvironmentPort = {
  getBackendPort,
  getMcpServers: ({ workspaceId, parentWorkspaceId, workflow }) => [
    getChildWorkspaceMcpServerConfig({
      nodeExecPath: configService.getNodeExecPath(),
      workspaceId,
      parentWorkspaceId,
      workflow,
      apiBaseUrl: getBackendBaseUrl(),
    }),
  ],
};
