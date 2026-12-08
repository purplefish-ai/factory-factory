import { basename } from 'node:path';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import type { HostProcess } from '@/backend/services/host-metrics';
import { type JobRunner, jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';
import type { IdleSuspensionCheck } from '@/backend/services/session';
import type { PRState } from '@/shared/core';

const JOB = 'idle-session-suspension';
const logger = createLogger(JOB);

/** How long a session must be idle before it may be suspended. */
export const IDLE_SUSPENSION_THRESHOLDS_MS = Object.freeze({
  /** Any session. */
  idle: 30 * 60_000,
  /** Every PR of the workspace is merged or closed. */
  terminalPr: 10 * 60_000,
  /** A runtime started only to browse subagents. */
  browseOnly: 5 * 60_000,
});

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'tcsh', 'csh']);

export interface IdleSessionWorkspace {
  workspaceId: string;
  prState: PRState;
}

export type IdleSuspensionCandidate = Extract<IdleSuspensionCheck, { eligible: true }> & {
  workspaceId: string | null;
  thresholdMs: number;
};

interface Dependencies {
  checkSessions: (signal: AbortSignal) => Promise<IdleSuspensionCheck[]>;
  /** The workspace a session belongs to, from the in-memory snapshot. */
  findWorkspace: (sessionId: string) => IdleSessionWorkspace | undefined;
  /** Every process on the machine; rejects where it cannot be read. */
  readProcesses: () => Promise<HostProcess[]>;
}

export function idleThresholdMs(
  check: Extract<IdleSuspensionCheck, { eligible: true }>,
  workspace: IdleSessionWorkspace | undefined
): number {
  if (check.browseOnly) {
    return IDLE_SUSPENSION_THRESHOLDS_MS.browseOnly;
  }
  if (workspace?.prState === 'MERGED' || workspace?.prState === 'CLOSED') {
    return IDLE_SUSPENSION_THRESHOLDS_MS.terminalPr;
  }
  return IDLE_SUSPENSION_THRESHOLDS_MS.idle;
}

function isShell(process: HostProcess): boolean {
  return SHELLS.has(basename(process.command).replace(/^-/, ''));
}

/**
 * Whether anything below `rootPid` runs in a shell. Agents run their tools
 * through a shell, while the provider CLI and its MCP servers are spawned
 * directly, so a shell under an idle adapter is work its tracker missed.
 */
export function hasShellDescendant(rootPid: number, processes: readonly HostProcess[]): boolean {
  const children = new Map<number, HostProcess[]>();
  for (const process of processes) {
    const siblings = children.get(process.ppid) ?? [];
    siblings.push(process);
    children.set(process.ppid, siblings);
  }
  const pending = [...(children.get(rootPid) ?? [])];
  const seen = new Set<number>([rootPid]);
  while (pending.length > 0) {
    const process = pending.pop();
    if (!process || seen.has(process.pid)) {
      continue;
    }
    seen.add(process.pid);
    if (isShell(process)) {
      return true;
    }
    pending.push(...(children.get(process.pid) ?? []));
  }
  return false;
}

/**
 * Finds agent sessions idle long enough to suspend: every
 * `SERVICE_INTERVAL_MS.idleSessionSuspension` it checks each live runtime,
 * applies the threshold for its workspace, and confirms no shell runs under
 * its adapter. It only reports candidates; it stops nothing.
 */
export class IdleSessionSuspension {
  /** Sessions already reported, so a session idle for hours is logged once. */
  private readonly reported = new Set<string>();

  constructor(
    private readonly dependencies: Dependencies,
    private readonly runner: JobRunner = jobRunner
  ) {
    runner.register({
      name: JOB,
      intervalMs: SERVICE_INTERVAL_MS.idleSessionSuspension,
      run: (signal) => this.run(signal),
    });
  }

  start(): void {
    this.runner.start(JOB);
  }

  async stop(): Promise<void> {
    await this.runner.stop(JOB);
  }

  async run(signal: AbortSignal): Promise<void> {
    const candidates = await this.findCandidates(signal);
    if (signal.aborted) {
      return;
    }
    const due = new Set(candidates.map((candidate) => candidate.sessionId));
    for (const sessionId of this.reported) {
      if (!due.has(sessionId)) {
        this.reported.delete(sessionId);
      }
    }
    for (const candidate of candidates) {
      if (this.reported.has(candidate.sessionId)) {
        continue;
      }
      this.reported.add(candidate.sessionId);
      logger.info('Idle session could be suspended', {
        sessionId: candidate.sessionId,
        workspaceId: candidate.workspaceId,
        idleMinutes: Math.floor(candidate.idleMs / 60_000),
        thresholdMinutes: candidate.thresholdMs / 60_000,
        browseOnly: candidate.browseOnly,
      });
    }
  }

  async findCandidates(signal: AbortSignal): Promise<IdleSuspensionCandidate[]> {
    if (signal.aborted) {
      return [];
    }
    const due: IdleSuspensionCandidate[] = [];
    for (const check of await this.dependencies.checkSessions(signal)) {
      if (!check.eligible) {
        continue;
      }
      const workspace = this.dependencies.findWorkspace(check.sessionId);
      const thresholdMs = idleThresholdMs(check, workspace);
      if (check.idleMs >= thresholdMs) {
        due.push({ ...check, workspaceId: workspace?.workspaceId ?? null, thresholdMs });
      }
    }
    if (due.length === 0 || signal.aborted) {
      return [];
    }
    let processes: HostProcess[];
    try {
      processes = await this.dependencies.readProcesses();
    } catch (error) {
      // Without the process table nothing can be shown to be quiet.
      logger.debug('Cannot read processes; suspending nothing', { error });
      return [];
    }
    return due.filter((candidate) => !hasShellDescendant(candidate.pid, processes));
  }
}
