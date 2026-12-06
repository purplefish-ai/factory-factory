import { createHash } from 'node:crypto';
import type { ToolAuditEvent } from '@/backend/interceptors/tool-audit-observers';
import {
  type AwsIdentity,
  TOOL_AUDIT_SCHEMA_VERSION,
  type ToolAuditRecord,
} from '@/shared/tool-audit';
import { boundReason, reduceInput } from './redact';

export interface SessionFacts {
  model?: string | null;
  permissionPreset?: string | null;
  origin?: string | null;
  projectId?: string | null;
  branch?: string | null;
}

export interface Decision {
  decision: 'allowed' | 'denied' | 'cancelled';
  decidedBy: 'user' | 'automatic';
}

export interface RecordEnv {
  installationId: string;
  bootId: string;
  host: { hostname: string; osUser: string; ffVersion: string };
  resolveSession?: (sessionId: string) => SessionFacts | undefined;
}

export type CapturedItem =
  | {
      kind: 'event';
      seq: number;
      identity: AwsIdentity | null;
      event: ToolAuditEvent;
      durationMs: number | null;
      /** The permission decision seen for this call, mirrored on its outcome. */
      decision: Decision | null;
    }
  | {
      kind: 'system';
      seq: number;
      identity: AwsIdentity | null;
      at: Date;
      phase: 'config' | 'heartbeat' | 'gap';
      payload?: Pick<ToolAuditRecord, 'config' | 'gap'>;
    };

export function eventIdOf(installationId: string, bootId: string, seq: number): string {
  return createHash('sha256').update(`${installationId}|${bootId}|${seq}`).digest('hex');
}

function base(item: CapturedItem, at: Date, env: RecordEnv) {
  return {
    schemaVersion: TOOL_AUDIT_SCHEMA_VERSION,
    eventId: eventIdOf(env.installationId, env.bootId, item.seq),
    occurredAt: at.toISOString(),
    installationId: env.installationId,
    bootId: env.bootId,
    seq: item.seq,
    host: env.host,
    awsIdentity: item.identity,
  } as const;
}

function outcome(
  event: ToolAuditEvent,
  decision: Decision | null,
  durationMs: number | null
): { result: NonNullable<ToolAuditRecord['result']>; redactions: number } {
  const result = event.result;
  const exitCode = result?.exitCode ?? null;
  // Any sign the call did not succeed counts, whichever the provider reported.
  const failed =
    event.phase === 'orphaned' ||
    result?.isError === true ||
    result?.status === 'failed' ||
    (result?.signal ?? null) !== null ||
    (exitCode !== null && exitCode !== 0) ||
    decision?.decision === 'denied' ||
    decision?.decision === 'cancelled';
  let redactions = 0;
  const reason = (text: string | undefined, fallback: string): string => {
    if (!text) {
      return fallback;
    }
    const bounded = boundReason(text);
    redactions += bounded.count;
    return bounded.text;
  };
  const make = (
    status: NonNullable<ToolAuditRecord['result']>['status'],
    failure: NonNullable<ToolAuditRecord['result']>['failure']
  ) => ({
    result: {
      status,
      exitCode,
      signal: result?.signal ?? null,
      durationMs,
      failure,
    },
    redactions,
  });
  if (event.phase === 'orphaned') {
    return make('orphaned', {
      category: 'no_terminal_status',
      reason: reason(result?.errorText, 'no terminal status reported'),
    });
  }
  if (!failed) {
    return make('succeeded', null);
  }
  if (decision?.decision === 'denied') {
    return make('denied', {
      category: decision.decidedBy === 'user' ? 'denied_by_user' : 'denied_by_policy',
      reason: reason(
        result?.errorText,
        decision.decidedBy === 'user'
          ? 'permission rejected by user'
          : 'permission rejected by policy'
      ),
    });
  }
  if (decision?.decision === 'cancelled') {
    return make('cancelled', {
      category: 'cancelled',
      reason: reason(result?.errorText, 'cancelled'),
    });
  }
  if (exitCode !== null && exitCode !== 0) {
    return make('failed', {
      category: 'nonzero_exit',
      reason: reason(result?.errorText, `exit code ${exitCode}`),
    });
  }
  return make('failed', {
    category: 'tool_error',
    reason: reason(result?.errorText, 'tool error'),
  });
}

/** Build the record for one captured item. Pure apart from the session lookup. */
export function buildRecord(item: CapturedItem, env: RecordEnv): ToolAuditRecord {
  if (item.kind === 'system') {
    return {
      ...base(item, item.at, env),
      phase: item.phase,
      ...item.payload,
      redactions: 0,
    };
  }
  const { event } = item;
  const facts = env.resolveSession?.(event.context.sessionId);
  const reduced = reduceInput(event.kind, event.input);
  const record: ToolAuditRecord = {
    ...base(item, event.context.timestamp, env),
    phase: event.phase,
    actor: {
      provider: event.context.provider ?? null,
      model: facts?.model ?? null,
      permissionPreset: facts?.permissionPreset ?? null,
      sessionId: event.context.sessionId,
      sessionOrigin: facts?.origin ?? null,
      subagentId: event.context.subagentId ?? null,
    },
    scope: {
      projectId: facts?.projectId ?? null,
      workspaceId: event.context.workspaceId ?? null,
      branch: facts?.branch ?? null,
      cwd: event.context.workingDir ?? null,
    },
    tool: {
      toolUseId: event.toolUseId,
      name: event.toolName,
      kind: event.kind ?? null,
      input: reduced.input,
      files: reduced.files,
      inputTruncated: reduced.truncated,
    },
    redactions: reduced.redactions,
  };
  addPhaseDetails(record, item, event);
  return record;
}

function addPhaseDetails(
  record: ToolAuditRecord,
  item: Extract<CapturedItem, { kind: 'event' }>,
  event: ToolAuditEvent
): void {
  if (event.phase === 'permission') {
    record.permission = event.permission;
    return;
  }
  if (event.phase === 'completed' || event.phase === 'orphaned') {
    record.permission = item.decision ?? { decision: 'none', decidedBy: null };
    const done = outcome(event, item.decision, item.durationMs);
    record.result = done.result;
    record.redactions += done.redactions;
  }
}
