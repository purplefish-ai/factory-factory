import { createLogger } from '@/backend/services/logger.service';
import type { CreateAcpClientParams } from './acp-client-factory';
import type { AcpProcessHandle } from './acp-process-handle';
import type { WorkspaceMcpGrant } from './types';

export const workspaceMcpName = 'factory-factory-child-workspace';
const logger = createLogger('acp-runtime-manager');

export type PrepareWorkspaceMcpGrant = (runtime: {
  sessionId: string;
  workspaceId: string;
  incarnationId: string;
  isActive(): boolean;
}) => Promise<WorkspaceMcpGrant | null>;

export async function createClientWithWorkspaceMcpGrant(
  params: CreateAcpClientParams,
  createClient: (input: CreateAcpClientParams) => Promise<AcpProcessHandle>
): Promise<AcpProcessHandle> {
  const { options, metadata } = params;
  const prepare = options.prepareWorkspaceMcpGrant;
  const servers = options.mcpServers;
  if (!(prepare && servers?.some((server) => server.name === workspaceMcpName))) {
    return createClient(params);
  }

  // The supervisor invokes this factory only for a new incarnation, after
  // serializing creation and checking its installed and pending clients.
  const pending = Promise.resolve()
    .then(() => prepare(metadata.incarnationId))
    .catch(() => {
      logger.warn('Workspace MCP grant lookup failed; starting without runtime-scoped tools', {
        sessionId: params.sessionId,
      });
      return null;
    });
  let grant: WorkspaceMcpGrant | null;
  try {
    grant = await Promise.race([pending, params.stopSignal.promise, params.shutdownSignal.promise]);
  } catch (error) {
    void pending.then(
      (late) => late?.revoke(),
      () => undefined
    );
    throw error;
  }
  if (!grant) {
    return createClient(params);
  }

  try {
    const mcpServers = servers.map((server) =>
      server.name === workspaceMcpName
        ? {
            ...server,
            env: { ...server.env, ...grant.environment },
          }
        : server
    );
    const handle = await createClient({
      ...params,
      options: { ...options, mcpServers },
      workspaceMcpSecret: grant.token,
    });
    if (handle.isRunning()) {
      handle.child.once('exit', grant.revoke);
    } else {
      grant.revoke();
    }
    return handle;
  } catch (error) {
    grant.revoke();
    throw error;
  }
}
