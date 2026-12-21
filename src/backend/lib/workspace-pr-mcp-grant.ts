import { createHash, randomBytes } from 'node:crypto';

export const workspacePrMcpGrantEnv = 'FF_WORKSPACE_PR_MCP_GRANT';

type WorkspaceRuntime = {
  sessionId: string;
  workspaceId: string;
  incarnationId: string;
  isActive(): boolean;
};

function digest(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export function createWorkspacePrMcpGrants() {
  return createRuntimeMcpGrants(workspacePrMcpGrantEnv, 'Workspace PR tools are unavailable.');
}

/**
 * Runtime-scoped MCP grants: a token handed to one agent runtime through the
 * environment variable `environmentName`, valid while that runtime is active.
 * Grants for one runtime share a token so the MCP server sends one header.
 */
export function createRuntimeMcpGrants(environmentName: string, unavailableMessage: string) {
  const grants = new Map<string, WorkspaceRuntime>();
  let disposed = false;
  return {
    prepare(runtime: WorkspaceRuntime, token = `ffpr_${randomBytes(32).toString('base64url')}`) {
      if (disposed) {
        throw new Error(unavailableMessage);
      }
      const key = digest(token);
      grants.set(key, runtime);
      return {
        token,
        environment: { [environmentName]: token },
        revoke: () => {
          if (grants.get(key) === runtime) {
            grants.delete(key);
          }
        },
      };
    },
    authorize(authorization: string | undefined) {
      const token = /^Bearer (ff(?:st|wg|pr)_[A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
      if (!token) {
        return null;
      }
      const key = digest(token);
      const runtime = grants.get(key);
      if (!runtime?.isActive()) {
        return null;
      }
      return {
        workspaceId: runtime.workspaceId,
        isCurrent: () => grants.get(key) === runtime && runtime.isActive(),
      };
    },
    dispose() {
      disposed = true;
      grants.clear();
    },
  };
}
