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
import { commandSignatures, MAX_SIGNATURES_PER_TURN } from './command-signature';

const logger = createLogger('activity-ledger');

const RETENTION_JOB = 'activity-ledger-retention';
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
}

function cap(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** Records prompts, turns and workspace identity. Every method is best effort and never throws. */
export class ActivityLedgerService {
  private ports: ActivityLedgerPorts | null = null;
  private readonly openTurns = new Map<string, ActivityTurnHandle>();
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
  }

  /** Starts the job that prunes rows older than the retention period. */
  startMaintenance(): void {
    jobRunner.start(RETENTION_JOB);
  }

  async stopMaintenance(): Promise<void> {
    await jobRunner.stop(RETENTION_JOB);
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
      startedAt: input.now ?? new Date(),
      segments: [...provenance],
      chain: Promise.resolve(),
      promptIds: [],
      interventions: [],
      ended: false,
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
      } satisfies ActivityTurnHandle);
    this.enqueue(target, async () => {
      const facts = await this.workspaceFacts(workspaceId);
      if (!facts) {
        return;
      }
      const ids = await this.recordSegments(target, facts, provenance);
      target.promptIds = [...target.promptIds, ...ids];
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
    // Read while the store is still hydrated; the transcript may be evicted later.
    let sigs: string[] = [];
    try {
      const inputs = this.ports?.readShellInputs(handle.sessionId, handle.startedAt) ?? [];
      sigs = inputs.flatMap((input) => commandSignatures(input)).slice(0, MAX_SIGNATURES_PER_TURN);
    } catch (error) {
      logger.debug('Command signature extraction failed', { error: String(error) });
    }
    if (this.openTurns.get(handle.sessionId) === handle) {
      this.openTurns.delete(handle.sessionId);
    }
    this.enqueue(handle, async () => {
      const facts = await this.workspaceFacts(handle.workspaceId);
      if (facts) {
        await this.saveTurn(handle, facts, endedAt, outcome, sigs);
      }
    });
  }

  /** The prompt was never sent (guard rejected it): forget it so a retry can record it. */
  abandonTurn(handle: ActivityTurnHandle | null): void {
    if (!handle || handle.ended) {
      return;
    }
    handle.ended = true;
    if (this.openTurns.get(handle.sessionId) === handle) {
      this.openTurns.delete(handle.sessionId);
    }
    this.enqueue(handle, async () => {
      const facts = await this.workspaceFacts(handle.workspaceId);
      const prompts = facts ? await this.resolveRows(handle, facts, handle.segments) : [];
      await activityLedgerAccessor.abandonTurn({
        sessionId: handle.sessionId,
        startedAt: handle.startedAt,
        prompts,
      });
    });
  }

  /**
   * Snapshots identity and PR facts so they outlive the workspace row. Idempotent, best effort,
   * and bounded: archive never waits longer than `timeoutMs` for it.
   */
  async finalizeWorkspace(workspaceId: string, timeoutMs = 2000): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.finalizeNow(workspaceId),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch (error) {
      logger.warn('Activity finalization failed; archive continues', {
        workspaceId,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async prune(now = new Date()) {
    const cutoff = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * DAY_MS);
    const removed = await activityLedgerAccessor.pruneOlderThan(cutoff);
    this.facts.clear();
    return removed;
  }

  async clear() {
    this.facts.clear();
    return await activityLedgerAccessor.clearAll();
  }

  private async finalizeNow(workspaceId: string): Promise<void> {
    this.facts.delete(workspaceId);
    const facts = await this.workspaceFacts(workspaceId);
    if (!facts) {
      return;
    }
    const now = new Date();
    await activityLedgerAccessor.finalizeWorkspace({
      workspaceId,
      projectId: facts.projectId,
      projectName: facts.projectName,
      name: facts.name,
      creationSource: facts.creationSource,
      createdAt: facts.createdAt,
      archivedAt: now,
      prFacts: facts.prFacts.map((fact) => ({ ...fact })),
      finalizedAt: now,
    });
    this.facts.delete(workspaceId);
  }

  private enqueue(handle: ActivityTurnHandle, task: () => Promise<void>): void {
    handle.chain = handle.chain.then(task).catch((error) => {
      logger.warn('Activity ledger write failed', {
        sessionId: handle.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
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
    segments: readonly PromptSegment[]
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const row of await this.resolveRows(handle, facts, segments)) {
      ids.push(await activityLedgerAccessor.recordPrompt(row));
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
