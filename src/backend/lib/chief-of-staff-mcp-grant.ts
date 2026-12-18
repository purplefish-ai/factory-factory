import { createRuntimeMcpGrants } from './workspace-pr-mcp-grant';

export const chiefOfStaffMcpGrantEnv = 'FF_CHIEF_OF_STAFF_MCP_GRANT';

/** Granted only to agent runtimes in the Chief of Staff project; see `app-context.ts`. */
export function createChiefOfStaffMcpGrants() {
  return createRuntimeMcpGrants(chiefOfStaffMcpGrantEnv, 'Chief of Staff tools are unavailable.');
}
