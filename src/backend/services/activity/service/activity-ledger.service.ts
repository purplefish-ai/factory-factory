import { activityLedgerAccessor } from '@/backend/services/activity/resources/activity-ledger.accessor';
import { SERVICE_INTERVAL_MS } from '@/backend/services/constants';
import { jobRunner } from '@/backend/services/job-runner.service';
import { createLogger } from '@/backend/services/logger.service';
import {
  ACTIVITY_EXTRACTOR_VERSION,
  ACTIVITY_LABEL_CAP,
  ACTIVITY_PROMPT_TEXT_CAP,
  ACTIVITY_RETENTION_DAYS,
  type ActivityOrigin,
  type ActivityTurnOutcome,
  type PrFact,
  type PromptProvenance,
  type PromptSegment,
  type TurnIntervention,
} from '@/shared/activity-ledger';
import type { Prisma } from '@prisma-gen/client';
import { type ActivityReconcilerPorts, reconcileActivity } from './activity-reconciler';
import { commandSignatures, MAX_SIGNATURES_PER_TURN } from './command-signature';

const logger = createLogger('activity-ledger');

const RETENTION_JOB = 'activity-ledger-retention';
const RECONCILE_JOB = 'activity-ledger-reconcile';
const MAX_INTERVENTIONS_PER_TURN = 100;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ActivityWorkspaceFacts {
  projectId: string;
  projectName: string;
  name: string;
  creationSource: string;
  createdAt: Date;
  prFacts: PrFact[];
}

/** What the ledger needs from outside its own tables; supplied through the domain bridges. */
export interface ActivityLedgerPorts {
  readWorkspace(workspaceId: string): Promise<ActivityWorkspaceFacts | null>;
  /** Shell command inputs the agent ran since `since`, from the in-memory transcript. */
  readShellInputs(sessionId: string, since: Date): string[];
  /** Enables the reconciler job that backfills workspaces from provider history. */
  reconcile?: ActivityReconcilerPorts;
}

export interface ActivityTurnHandle {
  readonly sessionId: string;
  readonly workspaceId: string;
  readonly startedAt: Date;
  readonly segments: PromptSegment[];
  /** Serializes this turn's writes so the end write always follows the start write. */
  chain: Promise<void>;
  promptIds: string[];
  readonly interventions: TurnIntervention[];
  ended: boolean;
  /** The ledger's clear counter when this turn began; a clear since then voids its writes. */
  readonly epoch: number;
  /** Prompt rows this turn inserted, so abandoning it never deletes another attempt's rows. */
  readonly createdPromptIds: string[];
  /** Prompts steered into this turn; they outlive it if it is abandoned. */
  readonly steeredPromptIds: string[];
  /** The turn that was open when this one began, restored if this one is abandoned. */
  readonly previous: ActivityTurnHandle | null;
  /** How the turn ended, once it has; a late change to its prompts rewrites it. */
  final?: { endedAt: Date; outcome: ActivityTurnOutcome; sigs: string[] };
}

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** Records prompts, turns and workspace identity. Every method is best effort and never throws. */
export class ActivityLedgerService {
  private ports: ActivityLedgerPorts | null = null;
  private readonly openTurns = new Map<string, ActivityTurnHandle>();
  private epoch = 0;
  private maintenanceStarted = false;
  /** Turn ends whose transcript scan has not run yet. */
  private deferred = 0;
  private readonly lastStartMs = new Map<string, number>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly facts = new Map<string, ActivityWorkspaceFacts | null>();

  configure(ports: ActivityLedgerPorts): void {
    this.ports = ports;
  }

  constructor() {
    jobRunner.register({
      name: RETENTION_JOB,
      intervalMs: SERVICE_INTERVAL_MS.activityRetention,
      runImmediately: true,
      run: async () => {
        const removed = await this.prune();
        if (removed.prompts + removed.turns + removed.workspaces > 0) {
          logger.info('Pruned activity ledger rows past retention', { ...removed });
        }
      },
    });
    // Prune first, then reconcile: the first run waits out the interval, so startup stays quiet.
    jobRunner.register({
      name: RECONCILE_JOB,
      intervalMs: SERVICE_INTERVAL_MS.activityReconcile,
      run: async (signal) => {
        const ports = this.ports?.reconcile;
        if (!ports) {
          return;
        }
        const result = await reconcileActivity(ports, signal);
        if (result.backfilled > 0 || result.drifted > 0) {
          logger.info('Reconciled activity ledger with provider history', { ...result });
        }
      },
    });
  }

  /** Starts the jobs that prune old rows and backfill workspaces from provider history. */
  startMaintenance(): void {
    this.maintenanceStarted = true;
    jobRunner.start(RETENTION_JOB);
    jobRunner.start(RECONCILE_JOB);
  }

  async stopMaintenance(): Promise<void> {
    this.maintenanceStarted = false;
    await Promise.all([jobRunner.stop(RETENTION_JOB), jobRunner.stop(RECONCILE_JOB)]);
  }

  /** Turns of one session are identified by start time, so two never share a millisecond. */
  private nextStart(sessionId: string): Date {
    const ms = Math.max(Date.now(), (this.lastStartMs.get(sessionId) ?? 0) + 1);
    this.lastStartMs.set(sessionId, ms);
    return new Date(ms);
  }

  /** Called when a prompt is about to be sent. Returns at once; writes happen behind it. */
  beginTurn(input: {
    sessionId: string;
    workspaceId: string | undefined;
    provenance: PromptProvenance;
    now?: Date;
  }): ActivityTurnHandle | null {
    const { sessionId, workspaceId, provenance } = input;
    if (!workspaceId || provenance.length === 0) {
      return null;
    }
    const handle: ActivityTurnHandle = {
      sessionId,
      workspaceId,
      startedAt: input.now ?? this.nextStart(sessionId),
      segments: [...provenance],
      chain: Promise.resolve(),
      promptIds: [],
      interventions: [],
      ended: false,
      epoch: this.epoch,
      createdPromptIds: [],
      steeredPromptIds: [],
      previous: this.openTurns.get(sessionId) ?? null,
    };
    this.openTurns.set(sessionId, handle);
    this.enqueue(handle, async () => {
      const facts = await this.workspaceFacts(workspaceId);
      if (!facts) {
        return;
      }
      handle.promptIds = await this.recordSegments(handle, facts, handle.segments);
      await this.saveTurn(handle, facts, null, null, []);
    });
    return handle;
  }

  /** A prompt steered into the running turn: recorded, and attached to that turn. */
  recordSteered(input: {
    sessionId: string;
    workspaceId: string | undefined;
    provenance: PromptProvenance;
  }): void {
    const { sessionId, workspaceId, provenance } = input;
    if (!workspaceId || provenance.length === 0) {
      return;
    }
    const turn = this.openTurns.get(sessionId);
    const target =
      turn ??
      ({
        sessionId,
        workspaceId,
        startedAt: new Date(),
        segments: [],
        chain: Promise.resolve(),
        promptIds: [],
        interventions: [],
        ended: true,
        epoch: this.epoch,
        createdPromptIds: [],
        steeredPromptIds: [],
        previous: null,
      } satisfies ActivityTurnHandle);
    this.enqueue(target, async () => {
      const facts = await this.workspaceFacts(workspaceId);
      if (!facts) {
        return;
      }
      // Steered rows are never deleted with an abandoned attempt: they were delivered.
      const ids = await this.recordSegments(target, facts, provenance, []);
      target.promptIds = [...target.promptIds, ...ids];
      target.steeredPromptIds.push(...ids);
    });
  }

  noteIntervention(sessionId: string, intervention: TurnIntervention): void {
    const turn = this.openTurns.get(sessionId);
    if (turn && turn.interventions.length < MAX_INTERVENTIONS_PER_TURN) {
      turn.interventions.push({ kind: intervention.kind, sig: cap(intervention.sig, 80) });
    }
  }

  endTurn(handle: ActivityTurnHandle | null, outcome: ActivityTurnOutcome): void {
    if (!handle || handle.ended) {
      return;
    }
    handle.ended = true;
    const endedAt = new Date();
    if (this.openTurns.get(handle.sessionId) === handle) {
      this.openTurns.delete(handle.sessionId);
    }
    // The turn-completion handler dispatches the next queued message from a timer scheduled just
    // after this call. A timer, then an immediate, runs after every timer already due, so the
    // transcript scan and command parsing wait until that dispatch has run. The port reads the
    // store that already exists and never creates one.
    this.deferred += 1;
    const defer = (run: () => void) => setTimeout(() => setImmediate(run), 0);
    defer(() => {
      let sigs: string[] = [];
      try {
        const inputs = this.ports?.readShellInputs(handle.sessionId, handle.startedAt) ?? [];
        sigs = inputs
          .flatMap((input) => commandSignatures(input))
          .slice(0, MAX_SIGNATURES_PER_TURN);
      } catch (error) {
        logger.debug('Command signature extraction failed', { error: String(error) });
      }
      handle.final = { endedAt, outcome, sigs };
      this.enqueue(handle, async () => {
        const facts = await this.workspaceFacts(handle.workspaceId);
        if (facts) {
          await this.saveTurn(handle, facts, endedAt, outcome, sigs);
        }
      });
      this.deferred -= 1;
    });
  }

  /**
   * The prompt was never sent (a guard rejected it, or a turn was already running): forget what
   * this attempt recorded so a retry can record it, and give the running turn back its place.
   */
  abandonTurn(handle: ActivityTurnHandle | null): void {
    if (!handle || handle.ended) {
      return;
    }
    handle.ended = true;
    if (this.openTurns.get(handle.sessionId) === handle) {
      if (handle.previous && !handle.previous.ended) {
        this.openTurns.set(handle.sessionId, handle.previous);
      } else {
        this.openTurns.delete(handle.sessionId);
      }
    }
    // Prompts steered while this attempt held the slot belong to the turn that is really running.
    const running = handle.previous;
    this.enqueue(handle, async () => {
      await activityLedgerAccessor.abandonTurn({
        sessionId: handle.sessionId,
        startedAt: handle.startedAt,
        promptIds: handle.createdPromptIds,
      });
    });
    if (running && handle.steeredPromptIds.length > 0) {
      const moved = [...handle.steeredPromptIds];
      // Through the running turn's own chain, so it cannot interleave with that turn's save.
      this.enqueue(running, async () => {
        running.promptIds = [...running.promptIds, ...moved];
        const facts = await this.workspaceFacts(running.workspaceId);
        if (facts && running.final) {
          // The turn was already saved without these ids: save it again.
          await this.saveTurn(
            running,
            facts,
            running.final.endedAt,
            running.final.outcome,
            running.final.sigs
          );
        }
      });
    }
  }

  /**
   * Before the worktree is removed: records who this workspace was and its PR facts. Refreshable,
   * because the archive may still fail; nothing here says the workspace was archived.
   */
  async snapshotWorkspace(workspaceId: string, timeoutMs = 2000): Promise<void> {
    await this.bounded(workspaceId, timeoutMs, () => this.writeSnapshot(workspaceId, false));
  }

  /**
   * Inside a workspace's deletion transaction: keeps who it was and its PR links (no `archivedAt`;
   * it was never archived). Best effort: a failure is logged and the delete goes on.
   */
  snapshotDeletedWorkspace(
    tx: Prisma.TransactionClient,
    workspace: {
      workspaceId: string;
      projectId: string;
      projectName: string;
      name: string;
      creationSource: string;
      createdAt: Date;
      prs: Array<{ url: string; state: string }>;
    }
  ): Promise<void> {
    return this.track(this.writeDeletedSnapshot(tx, workspace));
  }

  private async writeDeletedSnapshot(
    tx: Prisma.TransactionClient,
    workspace: Parameters<ActivityLedgerService['snapshotDeletedWorkspace']>[1]
  ): Promise<void> {
    const epoch = this.epoch;
    try {
      if (epoch !== this.epoch) {
        return;
      }
      await activityLedgerAccessor.snapshotWorkspace(
        {
          workspaceId: workspace.workspaceId,
          projectId: workspace.projectId,
          projectName: workspace.projectName,
          name: workspace.name,
          creationSource: workspace.creationSource,
          createdAt: workspace.createdAt,
          archivedAt: null,
          // Deleted now: retention counts from here, not from when the workspace was created.
          endedAt: new Date(),
          prFacts: workspace.prs.map(({ url, state }) => ({ url, state })),
          finalizedAt: null,
        },
        tx
      );
    } catch (error) {
      logger.warn('Activity snapshot failed; delete continues', {
        workspaceId: workspace.workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    this.facts.delete(workspace.workspaceId);
  }

  /** After the archive committed: marks the workspace archived. The first write wins. */
  async finalizeWorkspace(workspaceId: string, timeoutMs = 2000): Promise<void> {
    await this.bounded(workspaceId, timeoutMs, () => this.writeSnapshot(workspaceId, true));
  }

  async prune(now = new Date()) {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * DAY_MS);
    const removed = await activityLedgerAccessor.pruneOlderThan(cutoff);
    this.facts.clear();
    return removed;
  }

  async clear() {
    // Voids writes that have not started, then waits out the ones already past the check, so
    // nothing can write a row after the delete below.
    this.epoch += 1;
    this.openTurns.clear();
    this.facts.clear();
    await this.drain();
    // A reconcile run reads history for a long time. Stop it and wait, so it cannot rebuild what
    // is deleted below; it starts again afterwards and honours the cleared marker.
    await jobRunner.stop(RECONCILE_JOB);
    try {
      return await activityLedgerAccessor.clearAll();
    } finally {
      if (this.maintenanceStarted) {
        jobRunner.start(RECONCILE_JOB);
      }
    }
  }

  /** Never throws and never waits longer than `timeoutMs`: archive must not depend on the ledger. */
  private async bounded(workspaceId: string, timeoutMs: number, write: () => Promise<void>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        write(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch (error) {
      logger.warn('Activity snapshot failed; archive continues', {
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private writeSnapshot(workspaceId: string, archived: boolean): Promise<void> {
    return this.track(this.writeSnapshotNow(workspaceId, archived));
  }

  /** Lets `drain` (and so `clear`) wait for a write that is not part of a turn. */
  private track<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(
      () => undefined,
      () => undefined
    );
    this.inflight.add(settled);
    void settled.then(() => this.inflight.delete(settled));
    return work;
  }

  private async writeSnapshotNow(workspaceId: string, archived: boolean): Promise<void> {
    const epoch = this.epoch;
    this.facts.delete(workspaceId);
    const facts = await this.workspaceFacts(workspaceId);
    if (!facts || epoch !== this.epoch) {
      return;
    }
    const now = new Date();
    const row = {
      workspaceId,
      projectId: facts.projectId,
      projectName: facts.projectName,
      name: facts.name,
      creationSource: facts.creationSource,
      createdAt: facts.createdAt,
      archivedAt: archived ? now : null,
      endedAt: archived ? now : null,
      prFacts: facts.prFacts.map((fact) => ({ ...fact })),
      finalizedAt: archived ? now : null,
    };
    if (epoch !== this.epoch) {
      return;
    }
    await (archived
      ? activityLedgerAccessor.finalizeWorkspace(row)
      : activityLedgerAccessor.snapshotWorkspace(row));
    this.facts.delete(workspaceId);
  }

  private enqueue(handle: ActivityTurnHandle, task: () => Promise<void>): void {
    // A clear since this turn began voids it, so it cannot bring cleared rows back.
    const guarded = async () => {
      if (handle.epoch === this.epoch) {
        await task();
      }
    };
    const next = handle.chain.then(guarded).catch((error) => {
      logger.warn('Activity ledger write failed', {
        sessionId: handle.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
    handle.chain = next;
    this.inflight.add(next);
    void next.then(() => this.inflight.delete(next));
  }

  /** Waits for queued writes; shutdown calls this after sessions stop and before SQLite closes. */
  async drain(): Promise<void> {
    while (this.deferred > 0 || this.inflight.size > 0) {
      if (this.inflight.size > 0) {
        await Promise.allSettled([...this.inflight]);
      } else {
        // A turn end is waiting for its scan; give the timer a turn to run.
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
    }
  }

  private async workspaceFacts(workspaceId: string): Promise<ActivityWorkspaceFacts | null> {
    const cached = this.facts.get(workspaceId);
    if (cached) {
      return cached;
    }
    const facts = (await this.ports?.readWorkspace(workspaceId)) ?? null;
    if (facts) {
      this.facts.set(workspaceId, facts);
    }
    return facts;
  }

  private resolveOrigin(segment: PromptSegment, facts: ActivityWorkspaceFacts): ActivityOrigin {
    if (segment.origin !== 'INITIAL_INSTRUCTION') {
      return segment.origin;
    }
    switch (facts.creationSource) {
      case 'CHILD_WORKSPACE':
        return 'CHILD_CONTEXT';
      case 'PERIODIC_TASK':
      case 'EVENT_AGENT':
        return 'AUTOMATION';
      default:
        return 'HUMAN';
    }
  }

  private resolveRows(
    handle: ActivityTurnHandle,
    facts: ActivityWorkspaceFacts,
    segments: readonly PromptSegment[]
  ) {
    return Promise.resolve(
      segments.map((segment) => {
        const origin = this.resolveOrigin(segment, facts);
        // Only the user's own words are kept in full. Everything else is a label.
        const text =
          origin === 'HUMAN'
            ? cap(segment.text, ACTIVITY_PROMPT_TEXT_CAP)
            : cap(segment.text, ACTIVITY_LABEL_CAP);
        return {
          sessionId: handle.sessionId,
          workspaceId: handle.workspaceId,
          projectId: facts.projectId,
          origin,
          sourceRef: segment.sourceRef,
          text,
          createdAt: handle.startedAt,
        };
      })
    );
  }

  private async recordSegments(
    handle: ActivityTurnHandle,
    facts: ActivityWorkspaceFacts,
    segments: readonly PromptSegment[],
    created: string[] = handle.createdPromptIds
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const row of await this.resolveRows(handle, facts, segments)) {
      const saved = await activityLedgerAccessor.recordPrompt(row);
      ids.push(saved.id);
      if (saved.inserted) {
        created.push(saved.id);
      }
    }
    return ids;
  }

  private async saveTurn(
    handle: ActivityTurnHandle,
    facts: ActivityWorkspaceFacts,
    endedAt: Date | null,
    outcome: ActivityTurnOutcome | null,
    commandSigs: string[]
  ): Promise<void> {
    const row = {
      sessionId: handle.sessionId,
      workspaceId: handle.workspaceId,
      projectId: facts.projectId,
      promptIds: handle.promptIds,
      startedAt: handle.startedAt,
      endedAt,
      outcome,
      interventions: handle.interventions.map((item) => ({ ...item })),
      commandSigs,
      touchedDirs: [],
      extractorVersion: ACTIVITY_EXTRACTOR_VERSION,
    };
    await (endedAt ? activityLedgerAccessor.saveTurn(row) : activityLedgerAccessor.openTurn(row));
  }
}
