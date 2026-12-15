import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
/**
 * Workspace Snapshot Store Service
 *
 * A versioned, per-workspace in-memory store with field-level timestamp merging,
 * derived state recomputation via injected functions, and EventEmitter-based
 * change notifications.
 *
 * This is the foundational data structure for the Project Snapshot Service.
 * All subsequent phases (event collection, reconciliation, WebSocket transport,
 * client integration) build on this store.
 *
 * ARCH-02: No runtime service capsule dependencies. The workspace-local pure
 * read-state adapter is allowed; flow and sidebar derivation functions remain
 * injected via configure() at startup through the orchestration layer.
 */
import { assembleWorkspaceDerivedState } from '@/backend/lib/workspace-derived-state';
import { SERVICE_CACHE_TTL_MS } from '@/backend/services/constants';
import { createLogger } from '@/backend/services/logger.service';
import { toWorkspaceDerivedStateInput } from '@/backend/services/workspace/service/state/workspace-read-state';
import type {
  CIStatus,
  PRState,
  RatchetState,
  RunScriptStatus,
  WorkspaceStatus,
  WorkspaceSidebarStatus,
} from '@/shared/core';
import type { SessionSummary } from '@/shared/session-runtime';
import type { WorkspaceCiObservation, WorkspaceFlowPhase } from '@/shared/workspace-flow-state';
import { deriveWorkspacePRSelection } from '@/shared/workspace-pr';
import type { WorkspacePRSummary } from '@/shared/workspace-pr-summary';
import {
  snapshotFieldGroups as FIELD_GROUP_MAPPINGS,
  snapshotRequiredFields,
  type SnapshotUpdateInput,
  type SnapshotField,
} from '@/shared/workspace-projection-fields';
import {
  WorkspaceSnapshotEntrySchema,
  type SnapshotFieldGroup,
  type WorkspaceSnapshotEntry,
} from '@/shared/workspace-snapshot';
import type { WorkspaceStatusReason } from '@/shared/workspace-status-reason';
import { BranchFreshness } from './branch-freshness';
import { applyObservedEntry, PersistedDoneEntries } from './observed-column-entry';
import { PrProjectionFreshness } from './pr-projection-freshness';

export type { SnapshotFieldGroup, WorkspaceSnapshotEntry } from '@/shared/workspace-snapshot';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type WorkspaceSessionSummary = SessionSummary;

/**
 * Input type for upsert(). Contains optional versions of all raw + session +
 * reconciliation fields. Does NOT include derived fields (recomputed) or
 * version/computedAt/source (managed by the store).
 */
export type { SnapshotUpdateInput } from '@/shared/workspace-projection-fields';

/**
 * Interface for injected derivation functions (ARCH-02 compliance).
 * These are provided via configure() from the orchestration layer,
 * keeping this service free of domain imports.
 */
export interface SnapshotDerivationFns {
  deriveFlowState: (input: {
    prSummary?: WorkspacePRSummary;
    prUrl: string | null;
    prState: PRState;
    prCiStatus: CIStatus;
    prUpdatedAt: string | null; // NOTE: string, not Date -- snapshot stores ISO strings
    ratchetEnabled: boolean;
    ratchetState: RatchetState;
  }) => {
    phase: WorkspaceFlowPhase;
    ciObservation: WorkspaceCiObservation;
    hasActivePr: boolean;
    isWorking: boolean;
    shouldAnimateRatchetButton: boolean;
  };
  deriveSidebarStatus: (input: {
    isWorking: boolean;
    prSummary?: WorkspacePRSummary;
    prUrl: string | null;
    prState: PRState | null;
    prCiStatus: CIStatus | null;
    ratchetState: RatchetState | null;
  }) => WorkspaceSidebarStatus;
  /**
   * Persist a changed entry into Done so the column keeps its order across
   * restarts. Called synchronously; the writer owns ordering and failures.
   */
  persistDoneSince?: (workspaceId: string, doneSince: string | null) => void;
}

// ---------------------------------------------------------------------------
// Event constants and payload types
// ---------------------------------------------------------------------------

export const SNAPSHOT_CHANGED = 'snapshot_changed' as const;
export const SNAPSHOT_REMOVED = 'snapshot_removed' as const;

export interface SnapshotChangedEvent {
  workspaceId: string;
  projectId: string;
  entry: WorkspaceSnapshotEntry;
}

export interface SnapshotRemovedEvent {
  workspaceId: string;
  projectId: string;
}

export interface SnapshotUpsertResult {
  accepted: boolean;
  changed: boolean;
  emitted: boolean;
}

// ---------------------------------------------------------------------------
// Field-to-group mapping
// ---------------------------------------------------------------------------

type RemovalTombstone = { removedAt: number; expiresAt: number; timer: NodeJS.Timeout };

type FieldGroupMapping = {
  group: SnapshotFieldGroup;
  fields: readonly SnapshotField[];
};

// ---------------------------------------------------------------------------
// Logger
// ---------------------------------------------------------------------------

const logger = createLogger('workspace-snapshot-store');

// ---------------------------------------------------------------------------
// Default field timestamps
// ---------------------------------------------------------------------------

function createDefaultFieldTimestamps(): Record<SnapshotFieldGroup, number> {
  return {
    workspace: 0,
    pr: 0,
    session: 0,
    ratchet: 0,
    runScript: 0,
    reconciliation: 0,
    git: 0,
    metadata: 0,
  };
}

type GitStats = NonNullable<WorkspaceSnapshotEntry['gitStats']>;

function gitStatsEqual(left: GitStats | null, right: GitStats | null): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.total === right.total &&
      left.additions === right.additions &&
      left.deletions === right.deletions &&
      left.hasUncommitted === right.hasUncommitted)
  );
}

export function sessionSummariesEqual(
  left: WorkspaceSessionSummary[],
  right: WorkspaceSessionSummary[]
): boolean {
  return isDeepStrictEqual(
    [...left].sort((a, b) => a.sessionId.localeCompare(b.sessionId)),
    [...right].sort((a, b) => a.sessionId.localeCompare(b.sessionId))
  );
}

export function workspacePullRequestsEqual(
  left: WorkspaceSnapshotEntry['prs'],
  right: WorkspaceSnapshotEntry['prs']
): boolean {
  return isDeepStrictEqual(
    left?.slice().sort((a, b) => a.id.localeCompare(b.id)),
    right?.slice().sort((a, b) => a.id.localeCompare(b.id))
  );
}

function sidebarStatusesEqual(
  left: WorkspaceSidebarStatus,
  right: WorkspaceSidebarStatus
): boolean {
  return left.activityState === right.activityState && left.ciState === right.ciState;
}

function statusReasonsEqual(left: WorkspaceStatusReason, right: WorkspaceStatusReason): boolean {
  return (
    left.code === right.code &&
    left.label === right.label &&
    left.tone === right.tone &&
    left.dismissKey === right.dismissKey &&
    left.needsUser === right.needsUser
  );
}

function snapshotFieldValuesEqual(
  field: SnapshotField,
  left: WorkspaceSnapshotEntry[SnapshotField],
  right: WorkspaceSnapshotEntry[SnapshotField]
): boolean {
  if (field === 'prMonitoring' || field === 'conversationSummary' || field === 'parentWorkspace') {
    return isDeepStrictEqual(left, right);
  }
  if (field === 'gitStats') {
    return gitStatsEqual(left as GitStats | null, right as GitStats | null);
  }
  if (field === 'sessionSummaries') {
    return sessionSummariesEqual(
      left as WorkspaceSessionSummary[],
      right as WorkspaceSessionSummary[]
    );
  }
  if (field === 'prs') {
    return workspacePullRequestsEqual(
      left as WorkspaceSnapshotEntry['prs'],
      right as WorkspaceSnapshotEntry['prs']
    );
  }
  if (field === 'prSummary') {
    return isDeepStrictEqual(left, right);
  }
  return Object.is(left, right);
}

// ---------------------------------------------------------------------------
// WorkspaceSnapshotStore class
// ---------------------------------------------------------------------------

export class WorkspaceSnapshotStore extends EventEmitter {
  private entries = new Map<string, WorkspaceSnapshotEntry>();
  private projectIndex = new Map<string, Set<string>>();
  // Defaults make partial legacy entries usable, but only accepted input values
  // count toward the versioned complete-summary contract.
  private hydratedFields = new Map<string, Set<SnapshotField>>();
  private rawSessionIsWorkingByWorkspaceId = new Map<string, boolean>();
  private readonly branches = new BranchFreshness();
  private readonly persistedDone = new PersistedDoneEntries();
  private readonly prFreshness = new PrProjectionFreshness();
  /** Name freshness is independent of unrelated workspace/lifecycle observations. */
  private readonly nameTimestamps = new Map<string, number>();
  /**
   * Provisioning queue positions from the in-process initialization queue. Kept
   * apart from entries so a position published before the entry exists still
   * applies when it is created. No clock: the single publisher is synchronous.
   */
  private readonly initQueuePositions = new Map<string, number>();
  private deriveFns: SnapshotDerivationFns | null = null;
  /**
   * Removal timestamps per workspace. An upsert whose timestamp is not newer
   * than the removal is ignored, so a reconcile pass that read the DB before
   * an archive committed cannot momentarily resurrect the removed entry.
   */
  private removalTimestamps = new Map<string, RemovalTombstone>();

  private clearRemovalTombstone(workspaceId: string): void {
    const tombstone = this.removalTimestamps.get(workspaceId);
    if (tombstone) {
      clearTimeout(tombstone.timer);
    }
    this.removalTimestamps.delete(workspaceId);
  }

  private assignField<K extends SnapshotField>(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    field: K
  ): boolean {
    const value = update[field];
    if (value === undefined) {
      return false;
    }
    const nextValue = value as WorkspaceSnapshotEntry[K];
    if (snapshotFieldValuesEqual(field, entry[field], nextValue)) {
      return false;
    }
    entry[field] = nextValue;
    return true;
  }

  private assignRawField(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    field: SnapshotField
  ): boolean {
    if (field !== 'isWorking') {
      return this.assignField(entry, update, field);
    }

    const nextIsWorking = update.isWorking;
    if (
      nextIsWorking === undefined ||
      nextIsWorking === this.rawSessionIsWorkingByWorkspaceId.get(entry.workspaceId)
    ) {
      return false;
    }
    this.rawSessionIsWorkingByWorkspaceId.set(entry.workspaceId, nextIsWorking);
    return true;
  }

  /**
   * Configure derivation functions. Must be called before any upsert operations.
   * Typically called from domain-bridges orchestrator at startup.
   */
  configure(fns: SnapshotDerivationFns): void {
    this.deriveFns = fns;
    logger.info('Snapshot store configured with derivation functions');
  }

  /**
   * Get the derivation functions, throwing if not yet configured.
   */
  private get derive(): SnapshotDerivationFns {
    if (!this.deriveFns) {
      throw new Error('WorkspaceSnapshotStore not configured: call configure() first.');
    }
    return this.deriveFns;
  }

  /**
   * Create a new default snapshot entry for a workspace.
   */
  private createDefaultEntry(workspaceId: string, projectId: string): WorkspaceSnapshotEntry {
    this.rawSessionIsWorkingByWorkspaceId.set(workspaceId, false);
    this.hydratedFields.set(workspaceId, new Set());
    const initQueuePosition = this.initQueuePositions.get(workspaceId);
    return {
      ...(initQueuePosition !== undefined && { initQueuePosition }),
      workspaceId,
      projectId,
      version: 0,
      computedAt: '',
      source: '',
      name: '',
      status: 'NEW' as WorkspaceStatus,
      createdAt: '',
      branchName: null,
      prUrl: null,
      prNumber: null,
      prState: 'NONE' as PRState,
      prCiStatus: 'UNKNOWN' as CIStatus,
      prUpdatedAt: null,
      hasMergeConflict: false,
      ratchetEnabled: false,
      ratchetState: 'IDLE' as RatchetState,
      prMonitoring: {
        enabled: false,
        deliveryMode: 'MAIN',
        recipientSessionId: null,
        bindingRevision: 0,
        pauseReason: null,
        pendingEventCount: 0,
      },
      runScriptStatus: 'IDLE' as RunScriptStatus,
      hasHadSessions: false,
      isWorking: false,
      pendingRequestType: null,
      sessionSummaries: [],
      gitStats: null,
      lastActivityAt: null,
      sidebarStatus: { activityState: 'IDLE', ciState: 'NONE' },
      kanbanColumn: null,
      flowPhase: 'NO_PR',
      ciObservation: 'NOT_FETCHED',
      ratchetButtonAnimated: false,
      statusReason: {
        code: 'SETTING_UP',
        label: 'Setting up workspace',
        tone: 'working',
        needsUser: false,
      },
      fieldTimestamps: createDefaultFieldTimestamps(),
    };
  }

  /** Read-only diagnostic check using the same fence as ordinary name merges. */
  canAcceptNameObservation(workspaceId: string, nameUpdatedAt: number): boolean {
    return this.canMergeName(workspaceId, nameUpdatedAt);
  }

  private canMergeName(workspaceId: string, timestamp: number, acceptedRename = false): boolean {
    const previous = this.nameTimestamps.get(workspaceId);
    return (
      Number.isFinite(timestamp) &&
      (previous === undefined || timestamp > previous || (acceptedRename && timestamp === previous))
    );
  }

  private mergeName(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    observedAt: number,
    acceptedRename = false
  ): { accepted: boolean; rawChanged: boolean } {
    if (update.name === undefined) {
      return { accepted: false, rawChanged: false };
    }
    const timestamp = update.nameUpdatedAt ?? observedAt;
    if (!this.canMergeName(entry.workspaceId, timestamp, acceptedRename)) {
      return { accepted: false, rawChanged: false };
    }
    this.nameTimestamps.set(entry.workspaceId, timestamp);
    const hydrated = this.hydratedFields.get(entry.workspaceId) ?? new Set<SnapshotField>();
    this.hydratedFields.set(entry.workspaceId, hydrated);
    hydrated.add('name');
    const rawChanged = entry.name !== update.name;
    entry.name = update.name;
    return { accepted: true, rawChanged };
  }

  /**
   * Apply field-level timestamp merge: only update fields in a group
   * if the provided timestamp is newer than the existing group timestamp.
   */
  private canMergeGroup(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    mapping: FieldGroupMapping,
    timestamp: number,
    newerPrRevision: boolean
  ): boolean {
    if (
      !mapping.fields.some((field) => update[field] !== undefined) ||
      (timestamp <= (entry.fieldTimestamps[mapping.group] ?? 0) &&
        !(newerPrRevision && (mapping.group === 'pr' || mapping.group === 'ratchet')))
    ) {
      return false;
    }
    return true;
  }

  private advanceGroupTimestamp(
    entry: WorkspaceSnapshotEntry,
    group: SnapshotFieldGroup,
    timestamp: number,
    preserveRatchetTimestamp: boolean
  ): void {
    if (!(preserveRatchetTimestamp && group === 'ratchet')) {
      entry.fieldTimestamps[group] = Math.max(timestamp, entry.fieldTimestamps[group] ?? 0);
    }
  }

  private mergeFieldGroups(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    ts: number,
    newerPrRevision: boolean,
    preserveRatchetTimestamp: boolean
  ): { accepted: boolean; rawChanged: boolean } {
    let accepted = false;
    let rawChanged = false;
    const hydrated = this.hydratedFields.get(entry.workspaceId) ?? new Set<SnapshotField>();
    this.hydratedFields.set(entry.workspaceId, hydrated);
    for (const mapping of FIELD_GROUP_MAPPINGS) {
      if (!this.canMergeGroup(entry, update, mapping, ts, newerPrRevision)) {
        continue;
      }
      accepted = true;
      this.advanceGroupTimestamp(entry, mapping.group, ts, preserveRatchetTimestamp);
      this.prFreshness.accept(entry.workspaceId, update, mapping.group);
      for (const field of mapping.fields) {
        if (this.assignRawField(entry, update, field)) {
          rawChanged = true;
        }
        if (update[field] !== undefined) {
          hydrated.add(field);
        }
      }
    }
    return { accepted, rawChanged };
  }

  private updateSummaryCompleteness(entry: WorkspaceSnapshotEntry): boolean {
    const hydrated = this.hydratedFields.get(entry.workspaceId) ?? new Set<SnapshotField>();
    const complete =
      snapshotRequiredFields.every((field) => hydrated.has(field)) &&
      WorkspaceSnapshotEntrySchema.safeParse({ ...entry, summaryVersion: 1 }).success;
    const versionChanged = entry.summaryVersion !== (complete ? 1 : undefined);
    entry.summaryVersion = complete ? 1 : undefined;
    return versionChanged;
  }

  /**
   * Recompute all derived state fields on an entry using the injected
   * derivation functions.
   */
  private recomputeDerivedState(entry: WorkspaceSnapshotEntry): boolean {
    const sessionIsWorking = this.rawSessionIsWorkingByWorkspaceId.get(entry.workspaceId) ?? false;
    const flowState = this.derive.deriveFlowState({
      prSummary: entry.prSummary,
      prUrl: entry.prUrl,
      prState: entry.prState,
      prCiStatus: entry.prCiStatus,
      prUpdatedAt: entry.prUpdatedAt,
      ratchetEnabled: entry.ratchetEnabled,
      ratchetState: entry.ratchetState,
    });
    const derivedState = assembleWorkspaceDerivedState(
      toWorkspaceDerivedStateInput(entry, {
        sessionSummaries: entry.sessionSummaries,
        sessionIsWorking,
        pendingRequestType: entry.pendingRequestType,
        flowState,
      }),
      { deriveSidebarStatus: this.derive.deriveSidebarStatus }
    );

    let changed = false;
    // Derived from accepted collection facts: no independent clock, hydration or drift policy.
    if (entry.prs) {
      const selection = deriveWorkspacePRSelection(entry.prs);
      if (
        entry.selectedPrId !== selection.selectedPrId ||
        !isDeepStrictEqual(entry.selectedPr, selection.selectedPr)
      ) {
        Object.assign(entry, selection);
        changed = true;
      }
    }
    if (entry.isWorking !== derivedState.isWorking) {
      entry.isWorking = derivedState.isWorking;
      changed = true;
    }
    if (entry.flowPhase !== derivedState.flowPhase) {
      entry.flowPhase = derivedState.flowPhase;
      changed = true;
    }
    if (entry.ciObservation !== derivedState.ciObservation) {
      entry.ciObservation = derivedState.ciObservation;
      changed = true;
    }
    if (entry.ratchetButtonAnimated !== derivedState.ratchetButtonAnimated) {
      entry.ratchetButtonAnimated = derivedState.ratchetButtonAnimated;
      changed = true;
    }
    if (!statusReasonsEqual(entry.statusReason, derivedState.statusReason)) {
      entry.statusReason = derivedState.statusReason;
      changed = true;
    }
    if (entry.kanbanColumn !== derivedState.kanbanColumn) {
      entry.kanbanColumn = derivedState.kanbanColumn;
      changed = true;
    }
    if (!sidebarStatusesEqual(entry.sidebarStatus, derivedState.sidebarStatus)) {
      entry.sidebarStatus = derivedState.sidebarStatus;
      changed = true;
    }
    return changed;
  }

  /**
   * Update the project index when a workspace's projectId changes.
   */
  private updateProjectIndex(
    workspaceId: string,
    newProjectId: string,
    oldProjectId: string | undefined
  ): void {
    if (oldProjectId && oldProjectId !== newProjectId) {
      const oldSet = this.projectIndex.get(oldProjectId);
      if (oldSet) {
        oldSet.delete(workspaceId);
        if (oldSet.size === 0) {
          this.projectIndex.delete(oldProjectId);
        }
      }
    }

    let projectSet = this.projectIndex.get(newProjectId);
    if (!projectSet) {
      projectSet = new Set();
      this.projectIndex.set(newProjectId, projectSet);
    }
    projectSet.add(workspaceId);
  }

  private observeColumnEntry(
    entry: WorkspaceSnapshotEntry,
    previous: Parameters<typeof applyObservedEntry>[1],
    isNewEntry: boolean,
    timestamp: number
  ): void {
    applyObservedEntry(entry, previous, isNewEntry, timestamp);
    this.persistDoneSince(entry);
  }

  private persistDoneSince(entry: WorkspaceSnapshotEntry): void {
    const doneSince = entry.doneSince ?? null;
    if (this.persistedDone.claimWrite(entry.workspaceId, doneSince)) {
      this.derive.persistDoneSince?.(entry.workspaceId, doneSince);
    }
  }

  private columnState(entry: WorkspaceSnapshotEntry) {
    const { kanbanColumn, statusReason } = entry;
    return { kanbanColumn, statusReason };
  }

  /**
   * Restore the Done entry persisted before a restart, once per entry. A stored
   * entry outranks a move observed before this restore: leaving Done clears it,
   * so a workspace with one was still in Done when the previous server stopped,
   * and a move seen while hydrating after a restart is not a real one. An entry
   * outside Done clears a stale value.
   */
  restoreDoneSince(workspaceId: string, doneAt: string | null): SnapshotUpsertResult {
    const entry = this.entries.get(workspaceId);
    if (!(entry && this.persistedDone.restore(workspaceId, doneAt))) {
      return { accepted: false, changed: false, emitted: false };
    }
    const adopt = entry.kanbanColumn === 'DONE' && doneAt !== null && entry.doneSince !== doneAt;
    if (adopt) {
      entry.doneSince = doneAt;
    }
    this.persistDoneSince(entry);
    if (!adopt) {
      return { accepted: true, changed: false, emitted: false };
    }
    this.publishEntry(workspaceId, entry, 'restore:done_since', entry.projectId);
    return { accepted: true, changed: true, emitted: true };
  }

  /**
   * Insert or update a workspace snapshot entry.
   *
   * Field-level timestamp merging ensures concurrent updates preserve the
   * newest data per field group. Stale updates are ignored and do not emit.
   */
  upsert(
    workspaceId: string,
    update: SnapshotUpdateInput,
    source: string,
    timestamp?: number
  ): SnapshotUpsertResult {
    const ts = timestamp ?? Date.now();

    const tombstone = this.removalTimestamps.get(workspaceId);
    if (tombstone) {
      if (ts <= tombstone.removedAt) {
        logger.debug('Snapshot update ignored (workspace removed after update was computed)', {
          workspaceId,
          source,
        });
        return { accepted: false, changed: false, emitted: false };
      }
    }

    let entry = this.entries.get(workspaceId);
    const isNewEntry = entry === undefined;
    const oldProjectId = entry?.projectId;

    if (!entry) {
      if (!update.projectId) {
        throw new Error(
          `Cannot create snapshot for workspace ${workspaceId}: projectId is required on first upsert.`
        );
      }
      entry = this.createDefaultEntry(workspaceId, update.projectId);
    }
    if (tombstone) {
      this.clearRemovalTombstone(workspaceId);
    }

    const previous = this.columnState(entry);
    // Field-level timestamp merge
    const prProjection = this.prFreshness.prepare(workspaceId, update);
    const grouped = this.mergeFieldGroups(
      entry,
      prProjection.update,
      ts,
      prProjection.newer,
      prProjection.preserveRatchetTimestamp
    );
    const name = this.mergeName(entry, update, ts);
    const branch = this.mergeBranch(entry, update, ts);
    const mergeResult = {
      accepted: grouped.accepted || name.accepted || branch.accepted,
      rawChanged: grouped.rawChanged || name.rawChanged || branch.rawChanged,
    };

    if (!(isNewEntry || mergeResult.accepted)) {
      logger.debug('Snapshot update ignored (stale)', { workspaceId, source });
      return { accepted: false, changed: false, emitted: false };
    }

    // Derived state is now a pure function of the entry's raw fields, so this
    // recompute never disagrees with `mergeResult.rawChanged` in practice --
    // there is no longer a time-sensitive input (e.g. the old CI grace
    // period) that could change the derived output on its own. It still runs
    // on every upsert because it writes the entry's derived fields as a side
    // effect (not just this boolean); `derivedChanged` stays in the guard
    // below as a defensive fallback rather than a load-bearing case.
    const derivedChanged = this.recomputeDerivedState(entry);
    this.observeColumnEntry(entry, previous, isNewEntry, ts);
    const summaryChanged = this.updateSummaryCompleteness(entry);
    if (!(isNewEntry || mergeResult.rawChanged || derivedChanged || summaryChanged)) {
      logger.debug('Snapshot update accepted without value changes', { workspaceId, source });
      return { accepted: true, changed: false, emitted: false };
    }

    this.publishEntry(workspaceId, entry, source, oldProjectId);
    return { accepted: true, changed: true, emitted: true };
  }

  /** Creation facts can seed membership, but never replace observations or removals. */
  seedCreated(
    workspaceId: string,
    update: SnapshotUpdateInput,
    timestamp?: number
  ): SnapshotUpsertResult {
    if (
      this.entries.has(workspaceId) ||
      this.removalTimestamps.has(workspaceId) ||
      update.status === 'ARCHIVING' ||
      update.status === 'ARCHIVED'
    ) {
      return { accepted: false, changed: false, emitted: false };
    }
    const result = this.upsert(workspaceId, update, 'event:workspace_created', timestamp);
    if (result.accepted) {
      // A new row stores no Done entry, so its moves can be written right away.
      this.persistedDone.restore(workspaceId, null);
    }
    return result;
  }

  /**
   * Publish a committed name from the application's serialized rename writer.
   * Equal DB milliseconds are allowed only on this ordered accepted-write path;
   * ordinary observations must be strictly newer. Other field fences do not move.
   */
  publishAcceptedName(
    workspaceId: string,
    name: string,
    nameUpdatedAt: number
  ): SnapshotUpsertResult {
    const entry = this.entries.get(workspaceId);
    if (!entry || entry.status === 'ARCHIVING' || entry.status === 'ARCHIVED') {
      return { accepted: false, changed: false, emitted: false };
    }
    const result = this.mergeName(entry, { name, nameUpdatedAt }, nameUpdatedAt, true);
    if (!result.accepted) {
      return { accepted: false, changed: false, emitted: false };
    }
    const summaryChanged = this.updateSummaryCompleteness(entry);
    if (!(result.rawChanged || summaryChanged)) {
      return { accepted: true, changed: false, emitted: false };
    }
    this.publishEntry(workspaceId, entry, 'mutation:workspace_rename', entry.projectId);
    return { accepted: true, changed: true, emitted: true };
  }

  canAcceptBranchObservation(workspaceId: string, timestamp: number): boolean {
    return this.branches.canAccept(workspaceId, timestamp);
  }

  private mergeBranch(
    entry: WorkspaceSnapshotEntry,
    update: SnapshotUpdateInput,
    ts: number,
    acceptedWrite = false
  ) {
    const result = this.branches.merge(
      entry,
      update.branchName,
      update.branchUpdatedAt ?? ts,
      acceptedWrite
    );
    if (result.accepted) {
      this.hydratedFields.get(entry.workspaceId)?.add('branchName');
    }
    return result;
  }

  /**
   * Publish a workspace's provisioning queue position, or null once it leaves
   * the queue. Applies only to live entries; never creates or revives one.
   */
  publishInitQueuePosition(workspaceId: string, position: number | null): SnapshotUpsertResult {
    if (position === null) {
      this.initQueuePositions.delete(workspaceId);
    } else {
      this.initQueuePositions.set(workspaceId, position);
    }
    const entry = this.entries.get(workspaceId);
    if (!entry || entry.status === 'ARCHIVING' || entry.status === 'ARCHIVED') {
      return { accepted: false, changed: false, emitted: false };
    }
    if ((entry.initQueuePosition ?? null) === position) {
      return { accepted: true, changed: false, emitted: false };
    }
    entry.initQueuePosition = position;
    const previous = this.columnState(entry);
    this.recomputeDerivedState(entry);
    this.observeColumnEntry(entry, previous, false, Date.now());
    this.publishEntry(workspaceId, entry, 'init_queue', entry.projectId);
    return { accepted: true, changed: true, emitted: true };
  }

  /** Equal DB milliseconds are allowed only from the serialized branch writer. */
  publishAcceptedBranch(
    workspaceId: string,
    branchName: string | null,
    branchUpdatedAt: number
  ): SnapshotUpsertResult {
    const entry = this.entries.get(workspaceId);
    if (!entry || entry.status === 'ARCHIVING' || entry.status === 'ARCHIVED') {
      return { accepted: false, changed: false, emitted: false };
    }
    const result = this.mergeBranch(entry, { branchName, branchUpdatedAt }, branchUpdatedAt, true);
    if (!result.accepted) {
      return { accepted: false, changed: false, emitted: false };
    }
    const summaryChanged = this.updateSummaryCompleteness(entry);
    if (!(result.rawChanged || summaryChanged)) {
      return { accepted: true, changed: false, emitted: false };
    }
    this.publishEntry(workspaceId, entry, 'mutation:workspace_branch_rename', entry.projectId);
    return { accepted: true, changed: true, emitted: true };
  }

  private publishEntry(
    workspaceId: string,
    entry: WorkspaceSnapshotEntry,
    source: string,
    oldProjectId: string | undefined
  ): void {
    // Bump version and update metadata
    entry.version += 1;
    entry.computedAt = new Date().toISOString();
    entry.source = source;

    // Update project index and store entry
    this.updateProjectIndex(workspaceId, entry.projectId, oldProjectId);
    this.entries.set(workspaceId, entry);

    // Emit AFTER all state is consistent (per research pitfall 5)
    this.emit(SNAPSHOT_CHANGED, {
      workspaceId,
      projectId: entry.projectId,
      entry,
    } satisfies SnapshotChangedEvent);

    logger.debug('Snapshot updated', { workspaceId, version: entry.version, source });
  }

  /**
   * Remove a workspace snapshot entry.
   * Used when a workspace is archived or deleted.
   *
   * Records a removal timestamp so in-flight updates computed before the
   * removal (e.g. a concurrent reconcile pass) cannot re-insert the entry.
   * The tombstone is recorded even when the store has no entry yet: the
   * workspace may exist in a reconcile pass's DB read despite never having
   * been upserted here.
   */
  remove(workspaceId: string, timestamp?: number): boolean {
    const priorTombstone = this.removalTimestamps.get(workspaceId);
    const removedAt = Math.max(
      priorTombstone?.removedAt ?? Number.NEGATIVE_INFINITY,
      timestamp ?? Date.now()
    );
    this.clearRemovalTombstone(workspaceId);

    const expiresAt = Date.now() + SERVICE_CACHE_TTL_MS.workspaceSnapshotRemovalGrace;
    const timer = setTimeout(() => {
      const tombstone = this.removalTimestamps.get(workspaceId);
      if (tombstone?.expiresAt === expiresAt) {
        this.removalTimestamps.delete(workspaceId);
      }
    }, SERVICE_CACHE_TTL_MS.workspaceSnapshotRemovalGrace);
    timer.unref();
    this.removalTimestamps.set(workspaceId, { removedAt, expiresAt, timer });
    this.nameTimestamps.delete(workspaceId);
    // Queue positions mirror the provisioning queue, whose publisher clears them;
    // keep one here so a recreated entry still shows it.
    this.branches.remove(workspaceId);
    this.prFreshness.remove(workspaceId);
    this.persistedDone.remove(workspaceId);

    const entry = this.entries.get(workspaceId);
    if (!entry) {
      return false;
    }

    // Delete from entries map
    this.entries.delete(workspaceId);
    this.hydratedFields.delete(workspaceId);
    this.rawSessionIsWorkingByWorkspaceId.delete(workspaceId);

    // Remove from project index
    const projectSet = this.projectIndex.get(entry.projectId);
    if (projectSet) {
      projectSet.delete(workspaceId);
      if (projectSet.size === 0) {
        this.projectIndex.delete(entry.projectId);
      }
    }

    // Emit removal event
    const event: SnapshotRemovedEvent = {
      workspaceId,
      projectId: entry.projectId,
    };
    this.emit(SNAPSHOT_REMOVED, event);

    logger.debug('Snapshot removed', { workspaceId, projectId: entry.projectId });

    return true;
  }

  /**
   * Get a snapshot entry by workspace ID.
   */
  getByWorkspaceId(workspaceId: string): WorkspaceSnapshotEntry | undefined {
    return this.entries.get(workspaceId);
  }

  /**
   * Get all snapshot entries for a project.
   */
  getByProjectId(projectId: string): WorkspaceSnapshotEntry[] {
    const workspaceIds = this.projectIndex.get(projectId);
    if (!workspaceIds) {
      return [];
    }
    return [...workspaceIds]
      .map((id) => this.entries.get(id))
      .filter((entry): entry is WorkspaceSnapshotEntry => entry !== undefined);
  }

  /**
   * Get the current version of a workspace's snapshot.
   */
  getVersion(workspaceId: string): number | undefined {
    return this.entries.get(workspaceId)?.version;
  }

  /**
   * Get all workspace IDs currently in the store.
   * Used by reconciliation to detect stale entries.
   */
  getAllWorkspaceIds(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * Get the number of entries in the store (for testing/debugging).
   */
  size(): number {
    return this.entries.size;
  }

  /**
   * Get the number of retained removal tombstones (for testing/debugging).
   */
  removalTombstoneCount(): number {
    return this.removalTimestamps.size;
  }

  /**
   * Clear all entries and indexes. Useful for testing and server shutdown.
   */
  clear(): void {
    this.entries.clear();
    this.hydratedFields.clear();
    this.projectIndex.clear();
    this.rawSessionIsWorkingByWorkspaceId.clear();
    this.nameTimestamps.clear();
    this.initQueuePositions.clear();
    this.branches.clear();
    this.prFreshness.clear();
    this.persistedDone.clear();
    for (const tombstone of this.removalTimestamps.values()) {
      clearTimeout(tombstone.timer);
    }
    this.removalTimestamps.clear();
    logger.info('Snapshot store cleared');
  }
}

// ---------------------------------------------------------------------------
// Singleton export
// ---------------------------------------------------------------------------

export const workspaceSnapshotStore = new WorkspaceSnapshotStore();
