import { basename } from 'node:path';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import type { HostProcess } from '@/backend/services/host-metrics';
import { type JobRunner, jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';
import type { IdleSuspendChecks, IdleSuspensionCheck } from '@/backend/services/session';
import type { PRState } from '@/shared/core';

const JOB = 'idle-session-suspension';
const logger = createLogger(JOB);

/**
 * How long a session must be idle before it is suspended, each at most the
 * user's setting (`idleSessionSuspendMinutes`, 30 by default).
 */
export const IDLE_SUSPENSION_THRESHOLDS_MS = Object.freeze({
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
  /** The user's setting in minutes; null turns suspension off. */
  getSuspendMinutes: () => Promise<number | null>;
  checkSessions: (signal: AbortSignal) => Promise<IdleSuspensionCheck[]>;
  checkSession: (sessionId: string) => Promise<IdleSuspensionCheck>;
  /** The synchronous check run in the same tick as the stop reservation. */
  isQuiescentNow: (sessionId: string) => boolean;
  /** Stops the runtime if both checks pass just before the stop is reserved. */
  suspend: (sessionId: string, checks: IdleSuspendChecks) => Promise<boolean>;
  /** Sends anything queued meanwhile; the reservation fenced dispatch. */
  dispatchQueued: (sessionId: string) => Promise<void>;
  /** The workspace a session belongs to, from the in-memory snapshot. */
  findWorkspace: (sessionId: string) => IdleSessionWorkspace | undefined;
  /** Every process on the machine; rejects where it cannot be read. */
  readProcesses: () => Promise<HostProcess[]>;
}

export function idleThresholdMs(
  check: Extract<IdleSuspensionCheck, { eligible: true }>,
  workspace: IdleSessionWorkspace | undefined,
  settingMs: number
): number {
  if (check.browseOnly) {
    return Math.min(IDLE_SUSPENSION_THRESHOLDS_MS.browseOnly, settingMs);
  }
  if (workspace?.prState === 'MERGED' || workspace?.prState === 'CLOSED') {
    return Math.min(IDLE_SUSPENSION_THRESHOLDS_MS.terminalPr, settingMs);
  }
  return settingMs;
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
 * Suspends agent sessions idle long enough: every
 * `SERVICE_INTERVAL_MS.idleSessionSuspension` it checks each live runtime,
 * applies the threshold for its workspace, confirms no shell runs under its
 * adapter, and stops the runtime, repeating both checks under the stop
 * reservation. The next message starts the session again.
 */
export class IdleSessionSuspension {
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
    for (const candidate of await this.findCandidates(signal)) {
      if (signal.aborted) {
        return;
      }
      await this.suspendCandidate(candidate, signal);
    }
  }

  async findCandidates(signal: AbortSignal): Promise<IdleSuspensionCandidate[]> {
    const minutes = await this.dependencies.getSuspendMinutes();
    if (minutes === null || signal.aborted) {
      return [];
    }
    const due: IdleSuspensionCandidate[] = [];
    for (const check of await this.dependencies.checkSessions(signal)) {
      if (!check.eligible) {
        continue;
      }
      const workspace = this.dependencies.findWorkspace(check.sessionId);
      const thresholdMs = idleThresholdMs(check, workspace, minutes * 60_000);
      if (check.idleMs >= thresholdMs) {
        due.push({ ...check, workspaceId: workspace?.workspaceId ?? null, thresholdMs });
      }
    }
    if (due.length === 0 || signal.aborted) {
      return [];
    }
    const processes = await this.readProcessesOrNull();
    return processes
      ? due.filter((candidate) => !hasShellDescendant(candidate.pid, processes))
      : [];
  }

  private async suspendCandidate(
    candidate: IdleSuspensionCandidate,
    signal: AbortSignal
  ): Promise<void> {
    const { sessionId } = candidate;
    try {
      const suspended = await this.dependencies.suspend(sessionId, {
        stillIdle: () => this.stillIdle(candidate),
        quiescentNow: () => this.dependencies.isQuiescentNow(sessionId),
      });
      if (suspended) {
        logger.info('Suspended an idle agent session', {
          sessionId,
          workspaceId: candidate.workspaceId,
          idleMinutes: Math.floor(candidate.idleMs / 60_000),
          thresholdMinutes: candidate.thresholdMs / 60_000,
          browseOnly: candidate.browseOnly,
        });
      }
    } catch (error) {
      logger.warn('Failed to suspend an idle agent session', { sessionId, error });
    }
    if (signal.aborted) {
      // Shutdown stops every runtime next; do not start one for the queue.
      return;
    }
    try {
      await this.dependencies.dispatchQueued(sessionId);
    } catch (error) {
      logger.warn('Failed to dispatch after an idle suspension', { sessionId, error });
    }
  }

  /**
   * The check again, just before the stop: still eligible, and still past the
   * threshold the current setting and workspace give, so turning the setting
   * off or reopening a PR takes effect even for a candidate already found.
   */
  private async stillIdle(candidate: IdleSuspensionCandidate): Promise<boolean> {
    const minutes = await this.dependencies.getSuspendMinutes();
    const check = await this.dependencies.checkSession(candidate.sessionId);
    if (minutes === null || !check.eligible) {
      return false;
    }
    const workspace = this.dependencies.findWorkspace(candidate.sessionId);
    if (check.idleMs < idleThresholdMs(check, workspace, minutes * 60_000)) {
      return false;
    }
    const processes = await this.readProcessesOrNull();
    return processes !== null && !hasShellDescendant(check.pid, processes);
  }

  private async readProcessesOrNull(): Promise<HostProcess[] | null> {
    try {
      return await this.dependencies.readProcesses();
    } catch (error) {
      // Without the process table nothing can be shown to be quiet.
      logger.debug('Cannot read processes; suspending nothing', { error });
      return null;
    }
  }
}
