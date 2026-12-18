import { activityLedgerAccessor } from '@/backend/services/activity/resources/activity-ledger.accessor';
import { createLogger } from '@/backend/services/logger.service';
import type { HistoryMessage } from '@/shared/acp-protocol';
import { ACTIVITY_RETENTION_DAYS } from '@/shared/activity-ledger';
import { classifyHistoryUserMessage } from './history-origin';
import { originOfInitialInstruction, reconstructFromHistory } from './history-reconstruction';

const logger = createLogger('activity-reconciler');

const PAGE_SIZE = 50;
const MAX_BACKFILLS_PER_RUN = 20;
const MAX_DRIFT_CHECKS_PER_RUN = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Only workspaces touched this recently are compared against live data. */
const DRIFT_RECENT_DAYS = 7;

export interface BackfillSession {
  id: string;
  provider: 'CLAUDE' | 'CODEX';
  providerSessionId: string | null;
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
  /** Provider history through the account-aware loaders; null when it is gone or unreadable. */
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
  drifted: number;
  finalized: number;
}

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
 * Backfills workspaces that have no ledger rows from provider history, marked reconstructed,
 * and logs where the ledger disagrees with live data. Bounded per run and abortable; a
 * workspace is marked scanned even when its history is gone, so it is not retried.
 */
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
    const known = await activityLedgerAccessor.workspacesWithRows(ids);
    const unfinalized = await activityLedgerAccessor.unfinalizedSnapshots(ids);
    for (const workspace of page) {
      if (signal.aborted || result.backfilled >= MAX_BACKFILLS_PER_RUN) {
        break;
      }
      result.scanned += 1;
      if (known.has(workspace.id)) {
        // The archive committed but its finalize write never landed (a crash in between).
        if (workspace.status === 'ARCHIVED' && unfinalized.has(workspace.id)) {
          if (await activityLedgerAccessor.finalizeExisting(workspace.id, workspace.updatedAt)) {
            result.finalized += 1;
          }
        }
        if (workspace.updatedAt >= recent && driftChecks < MAX_DRIFT_CHECKS_PER_RUN) {
          driftChecks += 1;
          if (await checkDrift(ports, workspace, since, signal)) {
            result.drifted += 1;
          }
        }
        continue;
      }
      const written = await backfill(ports, workspace, since, result, signal);
      if (written === null) {
        break;
      }
      result.backfilled += 1;
      result.promptsWritten += written;
    }
    if (page.length < PAGE_SIZE) {
      break;
    }
  }
  return result;
}

async function backfill(
  ports: ActivityReconcilerPorts,
  workspace: BackfillWorkspace,
  since: Date,
  result: ReconcileResult,
  signal: AbortSignal
): Promise<number | null> {
  const prompts = [];
  const turns = [];
  const sessions = [...workspace.sessions].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime()
  );
  for (const [index, session] of sessions.entries()) {
    let history: readonly HistoryMessage[] | null = null;
    try {
      history = await untilAborted(ports.loadHistory(session, workspace), signal);
    } catch (error) {
      logger.debug('Provider history unreadable during backfill', {
        workspaceId: workspace.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (signal.aborted) {
      // Stopped mid-read: the history was not seen, so the workspace must stay unscanned.
      return null;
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
    });
    prompts.push(...rebuilt.prompts);
    turns.push(...rebuilt.turns);
  }
  await activityLedgerAccessor.saveReconstructed({
    prompts,
    turns,
    snapshot: snapshotRow(workspace, workspace.status === 'ARCHIVED'),
  });
  return prompts.length;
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
 * counts only, never prompt text.
 */
async function checkDrift(
  ports: ActivityReconcilerPorts,
  workspace: BackfillWorkspace,
  since: Date,
  signal: AbortSignal
): Promise<boolean> {
  const first = await activityLedgerAccessor.firstRecordedPromptAt(workspace.id);
  if (!first) {
    return false;
  }
  const from = first > since ? first : since;
  let inHistory = 0;
  for (const [index, session] of workspace.sessions.entries()) {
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
