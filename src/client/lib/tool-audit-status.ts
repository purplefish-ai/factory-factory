import type { ToolAuditStatus } from '@/shared/tool-audit';

const HEALTHY: ReadonlySet<ToolAuditStatus['code']> = new Set(['ok', 'starting', 'off']);

/** The log is on and delivery needs attention. */
export function isToolAuditUnhealthy(status: Pick<ToolAuditStatus, 'enabled' | 'code'>): boolean {
  return status.enabled && !HEALTHY.has(status.code);
}
