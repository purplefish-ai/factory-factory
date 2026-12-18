import { activityLedgerAccessor } from '@/backend/services/activity/resources/activity-ledger.accessor';
import { createLogger } from '@/backend/services/logger.service';
import type { HistoryMessage } from '@/shared/acp-protocol';
import { ACTIVITY_RETENTION_DAYS } from '@/shared/activity-ledger';
import { isInteractiveChatWorkflow } from '@/shared/adversarial-review';
import { classifyHistoryUserMessage } from './history-origin';
import {
  originOfInitialInstruction,
  type RebuiltTurn,
  reconstructFromHistory,
} from './history-reconstruction';

const logger = createLogger('activity-reconciler');

const PAGE_SIZE = 50;
const MAX_BACKFILLS_PER_RUN = 20;
/** Drift reads whole histories, so one workspace per run is all it costs. */
const MAX_DRIFT_CHECKS_PER_RUN = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Only workspaces touched this recently are compared against live data. */
const DRIFT_RECENT_DAYS = 1;
/** Rows per write transaction. Small, so other writers on the one connection never wait long. */
const WRITE_BATCH_PROMPTS = 100;
/** Workspaces whose prompts cannot be attributed to a person unless a session is plainly theirs. */
const AUTOMATED_SOURCES = new Set(['PERIODIC_TASK', 'EVENT_AGENT']);

export interface BackfillSession {
  id: string;
  provider: 'CLAUDE' | 'CODEX';
  providerSessionId: string | null;
  workflow: string;
  claudeAccountId: string | null;
  codexAccountId: string | null;
  createdAt: Date;
}

export interface BackfillWorkspace {
  id: string;
  projectId: string;
  projectName: string;
  name: string;
  creationSource: string;
  createdAt: Date;
  updatedAt: Date;
  worktreePath: string | null;
  status: string;
  sessions: BackfillSession[];
}

/** What the reconciler needs from the workspace and session capsules. */
export interface ActivityReconcilerPorts {
  /** Workspaces updated at or after `since`, in id order after the cursor. */
  listWorkspaces(input: {
    since: Date;
    afterId: string | null;
    take: number;
  }): Promise<BackfillWorkspace[]>;
  /**
   * Provider history through the account-aware loaders. Null when the history is gone (not found
   * or never started); a transient failure (too many open files, an unavailable account) throws.
   */
  loadHistory(
    session: BackfillSession,
    workspace: Pick<BackfillWorkspace, 'worktreePath'>
  ): Promise<readonly HistoryMessage[] | null>;
}

export interface ReconcileResult {
  scanned: number;
  backfilled: number;
  promptsWritten: number;
  historyMissing: number;
  /** Workspaces skipped this run because a read failed transiently; they are tried again. */
  deferred: number;
  drifted: number;
  finalized: number;
}

/** Only sessions a person chats in are rebuilt: the other workflows carry automated prompts. */
const isRebuiltSession = (session: BackfillSession) => isInteractiveChatWorkflow(session.workflow);

/** Whether a plain prompt in this workspace's session is certain to be the user's own words. */
const isTextCertain = (workspace: BackfillWorkspace) =>
  !AUTOMATED_SOURCES.has(workspace.creationSource);

/**
 * User prompts in a session's history from `from` on. The first plain prompt of a workspace's
 * first session is its instruction, recorded as AUTOMATION or CHILD_CONTEXT in automated
 * workspaces, so it is not counted there.
 */
function humanCount(
  history: readonly HistoryMessage[],
  from: Date,
  initialIsHuman: boolean
): number {
  let count = 0;
  let initialPending = !initialIsHuman;
  for (const message of history) {
    if (message.type !== 'user') {
      continue;
    }
    for (const segment of classifyHistoryUserMessage(message.content)) {
      if (segment.origin !== 'HUMAN') {
        continue;
      }
      if (initialPending) {
        initialPending = false;
        continue;
      }
      if (Date.parse(message.timestamp) >= from.getTime()) {
        count += 1;
      }
    }
  }
  return count;
}

/** Waits for a provider read, but never longer than the run: shutdown must not hang on a file. */
function untilAborted<T>(read: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    return Promise.resolve(null);
  }
  return new Promise<T | null>((resolve, reject) => {
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    read.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/**
 * Backfills workspaces whose provider history has not been read, marked reconstructed, and logs
 * where the ledger disagrees with live data. Bounded per run and abortable. A workspace is marked
 * scanned only after every read and write for it succeeded, or its history is plainly gone; an
 * aborted or failed read leaves it for the next run.
 */
/** Where the last drift check stopped, so successive runs look at different workspaces. */
const driftCursor = { after: '' };

export async function reconcileActivity(
  ports: ActivityReconcilerPorts,
  signal: AbortSignal,
  now = new Date()
): Promise<ReconcileResult> {
  const result: ReconcileResult = {
    scanned: 0,
    backfilled: 0,
    promptsWritten: 0,
    historyMissing: 0,
    deferred: 0,
    drifted: 0,
    finalized: 0,
  };
  const retentionStart = new Date(now.getTime() - ACTIVITY_RETENTION_DAYS * DAY_MS);
  // Nothing from before the last "clear activity history" is rebuilt.
  const clearedAt = await activityLedgerAccessor.clearedAt();
  const since = clearedAt && clearedAt > retentionStart ? clearedAt : retentionStart;
  const recent = new Date(now.getTime() - DRIFT_RECENT_DAYS * DAY_MS);
  let driftChecks = 0;
  let afterId: string | null = null;
  while (!signal.aborted && result.backfilled < MAX_BACKFILLS_PER_RUN) {
    const page = await ports.listWorkspaces({ since, afterId, take: PAGE_SIZE });
    if (page.length === 0) {
      break;
    }
    afterId = page.at(-1)?.id ?? null;
    const ids = page.map((w) => w.id);
    const scanned = await activityLedgerAccessor.scannedWorkspaces(ids);
    const live = await activityLedgerAccessor.workspacesWithLiveRows(ids);
    const unfinalized = await activityLedgerAccessor.unfinalizedSnapshots(ids);
    for (const workspace of page) {
      if (signal.aborted || result.backfilled >= MAX_BACKFILLS_PER_RUN) {
        break;
      }
      result.scanned += 1;
      // The archive committed but its finalize write never landed (a crash in between).
      if (workspace.status === 'ARCHIVED' && unfinalized.has(workspace.id)) {
        if (await activityLedgerAccessor.finalizeExisting(workspace.id, workspace.updatedAt)) {
          result.finalized += 1;
        }
      }
      if (!scanned.has(workspace.id)) {
        const outcome = await backfill(ports, workspace, {
          since,
          runStartedAt: now,
          signal,
          result,
        });
        if (outcome === 'aborted') {
          break;
        }
        if (outcome === 'deferred') {
          result.deferred += 1;
          continue;
        }
        result.backfilled += 1;
        continue;
      }
      if (
        live.has(workspace.id) &&
        workspace.updatedAt >= recent &&
        workspace.id > driftCursor.after &&
        isTextCertain(workspace) &&
        driftChecks < MAX_DRIFT_CHECKS_PER_RUN
      ) {
        driftChecks += 1;
        driftCursor.after = workspace.id;
        if (await checkDrift(ports, workspace, since, signal)) {
          result.drifted += 1;
        }
      }
    }
    if (page.length < PAGE_SIZE) {
      break;
    }
  }
  if (driftChecks === 0 && !signal.aborted) {
    // Reached the end without finding one: start over from the first workspace next run.
    driftCursor.after = '';
  }
  return result;
}

type BackfillOutcome = 'done' | 'deferred' | 'aborted';

async function backfill(
  ports: ActivityReconcilerPorts,
  workspace: BackfillWorkspace,
  run: { since: Date; runStartedAt: Date; signal: AbortSignal; result: ReconcileResult }
): Promise<BackfillOutcome> {
  const { since, runStartedAt, signal, result } = run;
  const sessions = [...workspace.sessions].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  // Only history before a session's first live row is rebuilt; the live rows cover the rest.
  const firstLive = await activityLedgerAccessor.firstLivePromptBySession(
    sessions.map((s) => s.id)
  );
  const prompts = [];
  const turns: RebuiltTurn[] = [];
  for (const [index, session] of sessions.entries()) {
    if (!isRebuiltSession(session)) {
      continue;
    }
    let history: readonly HistoryMessage[] | null = null;
    try {
      history = await untilAborted(ports.loadHistory(session, workspace), signal);
    } catch (error) {
      // A transient failure (too many open files, a busy file): do not mark it scanned.
      logger.debug('Provider history read failed during backfill; will retry', {
        workspaceId: workspace.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'deferred';
    }
    if (signal.aborted) {
      // Stopped mid-read: the history was not seen, so the workspace must stay unscanned.
      return 'aborted';
    }
    if (!history) {
      result.historyMissing += 1;
      continue;
    }
    const rebuilt = reconstructFromHistory(history, {
      sessionId: session.id,
      workspaceId: workspace.id,
      projectId: workspace.projectId,
      creationSource: workspace.creationSource,
      firstSession: index === 0,
      since,
      textCertain: isTextCertain(workspace),
      ...(firstLive.has(session.id) ? { before: firstLive.get(session.id) } : {}),
    });
    prompts.push(...rebuilt.prompts);
    turns.push(...rebuilt.turns);
  }
  const byRef = new Map(
    prompts.map((prompt) => [`${prompt.origin}\u0000${prompt.sourceRef}`, prompt])
  );
  let written = 0;
  for (let start = 0; start < turns.length;) {
    const batchTurns: RebuiltTurn[] = [];
    const batchPrompts = [];
    while (start < turns.length && batchPrompts.length < WRITE_BATCH_PROMPTS) {
      const turn = turns[start];
      start += 1;
      if (!turn) {
        break;
      }
      batchTurns.push(turn);
      for (const ref of turn.promptRefs) {
        const prompt = byRef.get(`${ref.origin}\u0000${ref.sourceRef}`);
        if (prompt) {
          batchPrompts.push(prompt);
        }
      }
    }
    if (signal.aborted) {
      return 'aborted';
    }
    const saved = await activityLedgerAccessor.saveReconstructedBatch({
      prompts: batchPrompts,
      turns: batchTurns,
      runStartedAt,
    });
    if (!saved.saved) {
      // History was cleared while this run was working: write nothing more for it.
      return 'aborted';
    }
    written += batchPrompts.length;
  }
  if (signal.aborted) {
    return 'aborted';
  }
  // The marker is last: a partial write above is retried, and the unique keys make that safe.
  await activityLedgerAccessor.markScanned(
    snapshotRow(workspace, workspace.status === 'ARCHIVED'),
    new Date()
  );
  result.promptsWritten += written;
  return 'done';
}

/**
 * The scanned marker. PR facts are unknown here. An archived workspace's time is approximated by
 * its last update, since the real archive time was never recorded; others stay unfinalized so the
 * archive still writes the real snapshot.
 */
function snapshotRow(workspace: BackfillWorkspace, archived: boolean) {
  return {
    workspaceId: workspace.id,
    projectId: workspace.projectId,
    projectName: workspace.projectName,
    name: workspace.name,
    creationSource: workspace.creationSource,
    createdAt: workspace.createdAt,
    archivedAt: archived ? workspace.updatedAt : null,
    endedAt: archived ? workspace.updatedAt : null,
    prFacts: [],
    finalizedAt: archived ? workspace.updatedAt : null,
  };
}

/**
 * Compares the user prompts the ledger recorded with those in provider history from the first
 * recorded prompt on. History holding more means a dispatch path did not record: logged with
 * counts only, never prompt text. Only sessions whose prompts are certainly the user's count.
 */
async function checkDrift(
  ports: ActivityReconcilerPorts,
  workspace: BackfillWorkspace,
  since: Date,
  signal: AbortSignal
): Promise<boolean> {
  if (!isTextCertain(workspace)) {
    return false;
  }
  const first = await activityLedgerAccessor.firstRecordedPromptAt(workspace.id);
  if (!first) {
    return false;
  }
  const from = first > since ? first : since;
  let inHistory = 0;
  for (const [index, session] of workspace.sessions.entries()) {
    if (!isRebuiltSession(session)) {
      continue;
    }
    try {
      const history = await untilAborted(ports.loadHistory(session, workspace), signal);
      inHistory += history
        ? humanCount(
            history,
            from,
            index > 0 || originOfInitialInstruction(workspace.creationSource) === 'HUMAN'
          )
        : 0;
    } catch {
      return false;
    }
  }
  const recorded = await activityLedgerAccessor.countRecordedHumanPrompts(workspace.id, from);
  if (inHistory <= recorded) {
    return false;
  }
  logger.warn('Activity ledger drift: provider history has more user prompts than were recorded', {
    workspaceId: workspace.id,
    inHistory,
    recorded,
    since: from.toISOString(),
  });
  return true;
}
