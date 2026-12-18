import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SessionStopTarget, AcpBackgroundWork } from '@/shared/acp-protocol/subagents';
import {
  type SubagentListResult,
  type SubagentReadResult,
  type SubagentSummary,
  type SubagentTranscriptUpdate,
  type SubagentsChangedParams,
  subagentTranscriptUpdateSchema,
  getSubagentThreadId,
  hasAgentBackgroundWork,
} from '@/shared/acp-protocol/subagents';
import { isAcpHistoryReplayEnd } from './acp-history-replay';
import {
  isActiveChildStatus,
  type NativeSubagentUpdate,
  nativeSubagentStatus,
  nativeSubagentUpdateSchema,
} from './acp-native-subagent';
import { traceNativeToolCompletion } from './acp-native-tool-trace';
import { AcpSubagentBrowseError } from './acp-runtime-errors';
import { normalizeSessionUpdateMessage } from './acp-stream-normalizer';
import { AcpTargetedStopControls, type AcpStopDispatch } from './acp-targeted-stop-controls';

const spawnedSchema = z.object({
  subagentSessionId: z.string().min(1),
  name: z.string(),
  task: z.string().optional(),
  prompt: z.string().optional(),
  capabilities: z.object({ cancel: z.record(z.string(), z.unknown()).nullish() }).optional(),
});
const modelOptionSchema = z.object({
  id: z.string(),
  category: z.string().nullish(),
  type: z.literal('select'),
  currentValue: z.string().trim().min(1),
});
const stateSchema = z.object({
  subagentSessionId: z.string().min(1),
  state: z.enum(['completed', 'failed', 'cancelled', 'disconnected']),
});
const taskSchema = z.object({
  asyncTaskId: z.string().min(1),
  canStop: z.boolean().optional(),
  name: z.string().optional(),
  taskType: z.string().optional(),
  state: z.enum(['running', 'paused', 'completed', 'failed', 'stopped']).optional(),
});

const MAX_CHILD_TRANSCRIPT_TURNS = 100;
const MAX_CHILD_TRANSCRIPT_BYTES = 2 * 1024 * 1024;

type TranscriptTurn = { updates: SubagentTranscriptUpdate[]; bytes: number };

type ChildSession = {
  parentSessionId: string;
  activeSessionId: string;
  startNewTurn: boolean;
  generationOffset: number;
  replayed: boolean;
  summary: SubagentSummary;
  turns: TranscriptTurn[];
  turnOffset: number;
  historyRevision: string;
  transcriptBytes: number;
  discardingTurn: boolean;
  previousUserChunk?: { messageId?: string | null };
  pendingPrompt: boolean;
  nativeState?: NativeSubagentUpdate['state'];
  nativeCancel?: boolean;
  receivedAirSpawn: boolean;
  directedMessages: Map<string, TranscriptTurn>;
};

export type SubagentToolUpdate = Extract<
  SubagentTranscriptUpdate,
  { sessionUpdate: 'tool_call' | 'tool_call_update' }
>;

type TrackerCallbacks = {
  /** Codex resumes one thread under successive native generation IDs. */
  groupCodexGenerations?: boolean;
  onSubagentsChanged?: (params: SubagentsChangedParams) => void;
  onTaskStatusChanged?: (active: boolean) => void;
  /** Child tool activity stays out of the parent transcript but still reaches observers. */
  onSubagentToolUpdate?: (subagentId: string, update: SubagentToolUpdate) => void;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function airMetadata(update: Record<string, unknown>): Record<string, unknown> | undefined {
  return record(record(record(update._meta)?.jetbrains)?.air);
}

function pageIndex(cursor: string | null | undefined, fallback: number): number {
  if (cursor == null) {
    return fallback;
  }
  if (!/^(0|[1-9]\d*)$/.test(cursor)) {
    throw new AcpSubagentBrowseError('INVALID_INPUT', 'Invalid sub-agent pagination cursor.');
  }
  const index = Number(cursor);
  if (!Number.isSafeInteger(index) || index > fallback) {
    throw new AcpSubagentBrowseError('INVALID_INPUT', 'Invalid sub-agent pagination cursor.');
  }
  return index;
}

/** Projects provider-owned child associations, work and transcripts. */
export class AcpNativeSessionTracker {
  private rootSessionId?: string;
  private readonly stopControls = new AcpTargetedStopControls();
  private readonly abandonedSessions = new Set<string>();
  private available = false;
  private replayingHistory = false;
  private attachment?: { id: string | number; method: 'session/load' | 'session/resume' };
  private loadResponseSeen = false;
  private workRevision = 0;
  private coverageGeneration = 0;
  private preserveReplayShellTasks = false;
  private readonly children = new Map<string, ChildSession>();
  private readonly activeTasks = new Map<
    string,
    { name: string; kind: AcpBackgroundWork['backgroundTasks'][number]['kind']; active: boolean }
  >();
  private readonly activeGoals = new Set<string>();
  private activityKey = JSON.stringify({
    backgroundTasks: [],
    runningSubagents: 0,
    activeGoals: 0,
  });

  private readonly provider: 'CLAUDE' | 'CODEX';

  constructor(private readonly callbacks: TrackerCallbacks = {}) {
    this.provider = callbacks.groupCodexGenerations ? 'CODEX' : 'CLAUDE';
  }

  setRootSessionId(sessionId: string): void {
    if (this.rootSessionId && this.rootSessionId !== sessionId) {
      this.resetSession();
    }
    this.abandonedSessions.delete(sessionId);
    this.rootSessionId = sessionId;
  }

  beginHistoryReplay(preserveShellTasks = false): void {
    this.coverageGeneration++;
    this.workRevision++;
    this.stopControls.clear();
    this.replayingHistory = true;
    this.loadResponseSeen = false;
    this.preserveReplayShellTasks = preserveShellTasks;
  }

  /** Replayed work is historical unless the adapter has independently reconciled it. */
  completeHistoryReplay(): void {
    if (!this.replayingHistory) {
      return;
    }
    for (const [id, task] of this.activeTasks) {
      // Codex only announces shell tasks recovered from its live terminal listing.
      if (!(this.preserveReplayShellTasks && task.kind === 'shell')) {
        this.activeTasks.delete(id);
      }
    }
    this.activeGoals.clear();
    for (const child of this.children.values()) {
      if (child.nativeState !== undefined || !child.receivedAirSpawn) {
        continue;
      }
      child.replayed = true;
      if (child.summary.status === 'running') {
        child.summary.status = 'interrupted';
        // Replay completion proves interruption, not when the historical work ended.
        child.summary.completedAt = null;
        this.changed(child.summary.id, 'completed');
      }
    }
    this.replayingHistory = false;
    this.publishActivity();
  }

  /** Discards abandoned load replay before a replacement session starts publishing. */
  resetSession(): void {
    this.coverageGeneration++;
    this.workRevision++;
    if (this.rootSessionId) {
      this.abandonedSessions.add(this.rootSessionId);
    }
    for (const sessionId of this.children.keys()) {
      this.abandonedSessions.add(sessionId);
    }
    this.stopControls.clear();
    this.rootSessionId = undefined;
    this.replayingHistory = false;
    this.attachment = undefined;
    this.loadResponseSeen = false;
    this.children.clear();
    this.activeTasks.clear();
    this.activeGoals.clear();
    this.publishActivity();
  }

  setCapabilities(capabilities: Record<string, unknown>): void {
    if (record(record(capabilities.sessionCapabilities)?.subagents)) {
      this.available = true;
    }
  }

  isAvailable(): boolean {
    return this.available || this.children.size > 0;
  }

  getBackgroundWork(): AcpBackgroundWork {
    if (this.replayingHistory) {
      return { backgroundTasks: [], runningSubagents: 0, activeGoals: 0 };
    }
    return {
      backgroundTasks: [...this.activeTasks]
        .filter(([, task]) => task.active)
        .map(([id, { name, kind }]) => ({ id, name, kind, ...this.controlFields('task', id) })),
      runningSubagents: [...this.children.values()].filter((child) =>
        isActiveChildStatus(child.summary.status)
      ).length,
      activeGoals: this.activeGoals.size,
    };
  }

  /** Live tracking facts, separate from presentation defaults during history replay. */
  getWorkObservation() {
    return {
      revision: this.workRevision,
      coverageGeneration: this.coverageGeneration,
      replaying: this.replayingHistory,
      rootSessionId: this.rootSessionId,
      work: this.getBackgroundWork(),
    };
  }

  getControlRuntimeId(): string {
    return this.stopControls.runtimeId;
  }

  resolveStopTarget(target: SessionStopTarget): AcpStopDispatch {
    return this.stopControls.resolve(target);
  }

  private controlFields(kind: SessionStopTarget['kind'], id: string) {
    const stopControl = this.replayingHistory ? undefined : this.stopControls.get(kind, id);
    return stopControl ? { stopControl } : {};
  }

  ownsSession(sessionId: string): boolean {
    return this.children.has(this.childId(sessionId));
  }

  onRawRequest(message: unknown): void {
    const request = record(message);
    const method = request?.method;
    if (
      (method === 'session/load' || method === 'session/resume') &&
      (typeof request?.id === 'string' || typeof request?.id === 'number')
    ) {
      this.attachment = { id: request.id, method };
      if (method === 'session/resume') {
        this.completeHistoryReplay();
      } else if (!this.replayingHistory) {
        this.beginHistoryReplay(this.preserveReplayShellTasks);
      }
    }
  }

  private observeAttachmentResponse(envelope: Record<string, unknown>): void {
    const attachment = this.attachment;
    if (
      !attachment ||
      envelope.id !== attachment.id ||
      'method' in envelope ||
      !(record(envelope.result) || Object.hasOwn(envelope, 'error'))
    ) {
      return;
    }
    this.attachment = undefined;
    if (Object.hasOwn(envelope, 'error')) {
      this.stopControls.clear();
      this.children.clear();
      this.activeGoals.clear();
      this.activeTasks.clear();
    } else if (attachment.method === 'session/load') {
      this.loadResponseSeen = true;
    } else {
      for (const child of this.children.values()) {
        this.refreshNativeControl(child);
      }
    }
    this.publishActivity();
  }

  private isNativeReplay(): boolean {
    return (
      this.attachment?.method === 'session/load' ||
      (this.replayingHistory && !this.loadResponseSeen)
    );
  }

  /** Returns true only when the decoded notification must not be passed to SDK validation. */
  onRawMessage(message: unknown): boolean {
    const envelope = record(normalizeSessionUpdateMessage(message));
    if (!envelope) {
      return false;
    }
    this.observeAttachmentResponse(envelope);
    const capabilities = record(record(envelope.result)?.agentCapabilities);
    if (capabilities) {
      this.setCapabilities(capabilities);
    }
    if (envelope.method !== 'session/update') {
      return false;
    }
    const params = record(envelope.params);
    const update = record(params?.update);
    if (!(params && update) || typeof params.sessionId !== 'string') {
      return false;
    }
    return this.handleSessionUpdate(params.sessionId, update);
  }

  private handleSessionUpdate(sessionId: string, update: Record<string, unknown>): boolean {
    if (this.abandonedSessions.has(this.childId(sessionId))) {
      traceNativeToolCompletion(this.traceScope(sessionId), update, 'abandoned_session');
      return true;
    }
    // A notice can precede session/new's response. It cannot identify the root.
    if (update.sessionUpdate === 'notice') {
      return this.rootSessionId !== undefined && sessionId !== this.rootSessionId;
    }
    if (
      this.rootSessionId === undefined &&
      (update.sessionUpdate === 'session_message' ||
        update.sessionUpdate === 'session_message_chunk')
    ) {
      // Preserve early messages for dispatch against the authoritative session/new reply.
      return false;
    }
    // Providers publish the parent spawn before any child output, including on load.
    this.rootSessionId ??= sessionId;
    if (this.consumeLifecycleUpdate(sessionId, update)) {
      return true;
    }
    if (sessionId === this.rootSessionId) {
      if (isAcpHistoryReplayEnd(update)) {
        this.completeHistoryReplay();
        return false;
      }
      this.trackGoal(sessionId, update);
      return false;
    }
    const child = this.children.get(this.childId(sessionId));
    if (child?.activeSessionId === sessionId) {
      this.trackModel(child, update);
      this.trackGoal(child.summary.id, update);
      this.append(child, update);
    } else {
      traceNativeToolCompletion(
        this.traceScope(sessionId, child?.summary.id),
        update,
        'unassociated_child'
      );
    }
    // Never let a foreign session's updates contaminate the root, even if its spawn was malformed.
    return true;
  }

  private consumeLifecycleUpdate(sessionId: string, update: Record<string, unknown>): boolean {
    const kind = update.sessionUpdate;
    const nativeLifecycle =
      kind === 'subagent_update' ||
      kind === 'subagent_spawned' ||
      kind === 'subagent_state_update' ||
      (typeof kind === 'string' && kind.startsWith('async_task_'));
    if (!nativeLifecycle) {
      return false;
    }
    if (sessionId !== this.rootSessionId && !this.ownsSession(sessionId)) {
      return true;
    }
    // A saved parent ID may still settle existing nested work after a resume,
    // but only its active generation can start or reactivate work.
    if (
      sessionId !== this.rootSessionId &&
      this.children.get(this.childId(sessionId))?.activeSessionId !== sessionId &&
      kind !== 'subagent_state_update' &&
      !(kind === 'async_task_state_update' && update.state !== 'running')
    ) {
      return true;
    }
    switch (kind) {
      case 'subagent_update':
        this.updateNativeChild(sessionId, update);
        break;
      case 'subagent_spawned':
        this.spawn(sessionId, update);
        break;
      case 'subagent_state_update':
        this.finish(sessionId, update);
        break;
      default:
        this.trackTask(sessionId, update);
    }
    return true;
  }

  private trackModel(child: ChildSession, update: Record<string, unknown>): void {
    if (update.sessionUpdate !== 'config_option_update' || !Array.isArray(update.configOptions)) {
      return;
    }
    for (const option of update.configOptions) {
      const parsed = modelOptionSchema.safeParse(option);
      if (!parsed.success || (parsed.data.category !== 'model' && parsed.data.id !== 'model')) {
        continue;
      }
      if (child.summary.model !== parsed.data.currentValue) {
        child.summary.model = parsed.data.currentValue;
        // Claude can refine a replayed child's model after the replay marker.
        // That metadata does not date the child's historical activity.
        if (!child.replayed) {
          child.summary.updatedAt = this.observationTimestamp();
        }
        this.changed(child.summary.id, 'updated');
      }
      return;
    }
  }

  private trackGoal(sessionId: string, update: Record<string, unknown>): void {
    if (update.sessionUpdate !== 'session_info_update') {
      return;
    }
    const air = airMetadata(update);
    if (!(air && Object.hasOwn(air, 'goal'))) {
      return;
    }
    if (record(air.goal)?.status === 'active') {
      this.activeGoals.add(sessionId);
    } else {
      this.activeGoals.delete(sessionId);
    }
    this.publishActivity();
  }

  list(input: { cursor?: string | null; limit: number }): SubagentListResult {
    const children = [...this.children.values()];
    const start = pageIndex(input.cursor, children.length);
    const offset = input.cursor == null ? 0 : start;
    const end = Math.min(offset + input.limit, children.length);
    return {
      subagents: children.slice(offset, end).map((child) => ({
        ...child.summary,
        ...this.controlFields('subagent', child.summary.id),
      })),
      nextCursor: end < children.length ? String(end) : null,
    };
  }

  read(input: { subagentId: string; cursor?: string | null; limit: number }): SubagentReadResult {
    const child = this.children.get(this.childId(input.subagentId));
    if (!child) {
      throw new AcpSubagentBrowseError(
        'NOT_FOUND',
        'Sub-agent transcript not found for this session.'
      );
    }
    const end = pageIndex(input.cursor, child.turnOffset + child.turns.length);
    if (input.cursor != null && child.turnOffset > 0 && end <= child.turnOffset) {
      throw new AcpSubagentBrowseError('INVALID_INPUT', 'Sub-agent pagination cursor has expired.');
    }
    const start = Math.max(child.turnOffset, end - input.limit);
    return {
      projectionBoundary: 'turn',
      historyRevision: child.historyRevision,
      // Stored updates are never mutated, so a fresh array is enough; deep-cloning a
      // multi-megabyte transcript on every read blocked the event loop.
      updates: child.turns
        .slice(start - child.turnOffset, end - child.turnOffset)
        .flatMap((turn) => turn.updates),
      nextCursor: start > child.turnOffset ? String(start) : null,
    };
  }

  private spawn(parentSessionId: string, update: Record<string, unknown>): void {
    const parsed = spawnedSchema.safeParse(update);
    if (!parsed.success) {
      return;
    }
    const { subagentSessionId, name, task, prompt, capabilities } = parsed.data;
    const association = this.associateChild(parentSessionId, subagentSessionId, false);
    if (!association) {
      return;
    }
    const { child, created } = association;
    if (child.receivedAirSpawn) {
      return;
    }
    child.receivedAirSpawn = true;
    child.summary.name ??= name;
    child.summary.latestActivity ??= task?.slice(-500) ?? null;
    if (child.nativeState === undefined) {
      child.summary.status = 'running';
      child.summary.createdAt ??= this.observationTimestamp();
      child.summary.updatedAt = this.observationTimestamp();
    }
    if (prompt && child.turns.length === 0) {
      this.appendTurn(child, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: prompt },
      });
      child.pendingPrompt = true;
    }
    if (child.nativeCancel === undefined) {
      this.setChildControl(child, capabilities);
    }
    this.changed(child.summary.id, created ? 'created' : 'updated');
    this.publishActivity();
  }

  private associateChild(
    parentSessionId: string,
    childSessionId: string,
    native: boolean
  ): { child: ChildSession; created: boolean } | undefined {
    const id = this.childId(childSessionId);
    const parentId = this.childId(parentSessionId);
    const nativeGeneration = id === childSessionId ? 1 : Number(childSessionId.split(':').at(-1));
    if (
      !Number.isSafeInteger(nativeGeneration) ||
      id === this.childId(this.rootSessionId ?? '') ||
      id === parentId
    ) {
      return;
    }
    const previous = this.children.get(id);
    if (previous) {
      if (
        this.childId(previous.parentSessionId) !== parentId ||
        (previous.parentSessionId !== parentSessionId &&
          previous.activeSessionId === childSessionId)
      ) {
        return;
      }
      const nextGeneration =
        previous.replayed && this.callbacks.groupCodexGenerations && !native
          ? (previous.summary.generation ?? 1) + 1
          : nativeGeneration + previous.generationOffset;
      if (
        previous.activeSessionId !== childSessionId ||
        nextGeneration > (previous.summary.generation ?? 1)
      ) {
        if (nextGeneration <= (previous.summary.generation ?? 1)) {
          return;
        }
        this.resetChildGeneration(
          previous,
          parentSessionId,
          childSessionId,
          nextGeneration,
          nativeGeneration
        );
      }
      return { child: previous, created: false };
    }
    const child: ChildSession = {
      parentSessionId,
      activeSessionId: childSessionId,
      startNewTurn: false,
      generationOffset: 0,
      replayed: native && this.isNativeReplay(),
      turns: [],
      turnOffset: 0,
      historyRevision: randomUUID(),
      transcriptBytes: 0,
      discardingTurn: false,
      pendingPrompt: false,
      receivedAirSpawn: false,
      directedMessages: new Map(),
      summary: {
        id,
        ...(this.callbacks.groupCodexGenerations ? { generation: nativeGeneration } : {}),
        name: null,
        status: 'unknown',
        createdAt: null,
        updatedAt: null,
        completedAt: null,
        latestActivity: null,
        resultPreview: null,
      },
    };
    this.children.set(id, child);
    return { child, created: true };
  }

  private resetChildGeneration(
    child: ChildSession,
    parentSessionId: string,
    childSessionId: string,
    generation: number,
    nativeGeneration: number
  ): void {
    this.stopControls.invalidateSession(child.activeSessionId);
    child.activeSessionId = childSessionId;
    child.parentSessionId = parentSessionId;
    child.generationOffset = generation - nativeGeneration;
    child.startNewTurn = true;
    child.previousUserChunk = undefined;
    child.pendingPrompt = false;
    child.historyRevision = randomUUID();
    child.receivedAirSpawn = false;
    child.summary.nativeLifecycle = undefined;
    child.nativeState = undefined;
    child.nativeCancel = undefined;
    child.replayed = false;
    child.summary.model = undefined;
    child.summary.status = 'unknown';
    child.summary.generation = generation;
    child.summary.completedAt = null;
  }

  private updateNativeChild(parentSessionId: string, update: Record<string, unknown>): void {
    const parsed = nativeSubagentUpdateSchema.safeParse(update);
    if (!parsed.success) {
      return;
    }
    const { sessionId, title, description, capabilities, state } = parsed.data;
    const association = this.associateChild(parentSessionId, sessionId, true);
    if (!association) {
      return;
    }
    const { child, created } = association;
    child.summary.nativeLifecycle = true;
    const before = child.summary.status;
    if (title !== undefined) {
      child.summary.name = title;
    }
    if (description && !child.summary.latestActivity) {
      child.summary.latestActivity = description.slice(-500);
    }
    if (capabilities !== undefined && !this.isNativeReplay()) {
      child.nativeCancel = !!capabilities?.cancel;
    }
    if (state !== undefined) {
      this.applyNativeState(child, state);
    }
    this.refreshNativeControl(child);
    const stopped =
      isActiveChildStatus(before) && state?.state === 'idle' && child.summary.status !== 'idle';
    if (!this.isNativeReplay() || created || stopped) {
      this.changed(child.summary.id, created ? 'created' : stopped ? 'completed' : 'updated');
    }
    this.publishActivity();
  }

  private applyNativeState(child: ChildSession, snapshot: NativeSubagentUpdate['state']): void {
    const historical = this.isNativeReplay();
    const before = child.summary.status;
    const wasReplayed = child.replayed;
    const status = nativeSubagentStatus(snapshot, historical);
    // Explicit null clears the native observation, allowing a later AIR report.
    child.nativeState = snapshot ?? undefined;
    if (!historical && child.replayed && isActiveChildStatus(status)) {
      child.replayed = false;
      child.startNewTurn = true;
    }
    if (status === before) {
      return;
    }
    const now = historical ? null : new Date().toISOString();
    child.summary.status = status;
    child.summary.updatedAt = now;
    if (isActiveChildStatus(status)) {
      if (!wasReplayed) {
        child.summary.createdAt ??= now;
      }
      child.summary.completedAt = null;
    } else {
      if (snapshot?.state === 'idle') {
        this.stopControls.invalidateSession(child.activeSessionId);
        this.activeGoals.delete(child.summary.id);
      }
      child.summary.completedAt = snapshot?.state === 'idle' && status !== 'idle' ? now : null;
    }
  }

  private refreshNativeControl(child: ChildSession): void {
    if (this.isNativeReplay() || child.nativeCancel === undefined) {
      return;
    }
    this.stopControls.set(
      child.summary.id,
      { kind: 'subagent', sessionId: child.activeSessionId },
      this.attachment === undefined &&
        child.nativeCancel &&
        (isActiveChildStatus(child.summary.status) || child.summary.status === 'unknown')
    );
  }

  private setChildControl(child: ChildSession, capabilities: unknown): void {
    const capability = record(capabilities);
    this.stopControls.set(
      child.summary.id,
      { kind: 'subagent', sessionId: child.activeSessionId },
      !this.replayingHistory && !!record(capability?.cancel)
    );
  }

  private finish(parentSessionId: string, update: Record<string, unknown>): void {
    const parsed = stateSchema.safeParse(update);
    if (!parsed.success) {
      return;
    }
    const child = this.children.get(this.childId(parsed.data.subagentSessionId));
    if (
      !child ||
      child.parentSessionId !== parentSessionId ||
      child.activeSessionId !== parsed.data.subagentSessionId ||
      child.nativeState !== undefined
    ) {
      return;
    }
    const status = parsed.data.state === 'disconnected' ? 'interrupted' : parsed.data.state;
    if (status === child.summary.status) {
      return;
    }
    child.summary.status = status;
    child.summary.updatedAt = this.observationTimestamp();
    child.summary.completedAt = child.summary.updatedAt;
    this.stopControls.invalidateSession(child.activeSessionId);
    this.activeGoals.delete(child.summary.id);
    this.changed(child.summary.id, 'completed');
    this.publishActivity();
  }

  private append(child: ChildSession, update: Record<string, unknown>): void {
    const parsed = subagentTranscriptUpdateSchema.safeParse(update);
    const scope = this.traceScope(child.activeSessionId, child.summary.id);
    if (!parsed.success) {
      traceNativeToolCompletion(scope, update, 'invalid_update');
      return;
    }
    const updateValue = parsed.data;
    const directed =
      updateValue.sessionUpdate === 'session_message' ||
      updateValue.sessionUpdate === 'session_message_chunk';
    const value = directed
      ? {
          ...updateValue,
          messageId: JSON.stringify([child.activeSessionId, updateValue.messageId]),
        }
      : updateValue;
    const historical =
      directed || child.summary.nativeLifecycle ? this.isNativeReplay() : this.replayingHistory;
    this.workRevision++;
    this.appendTurn(child, value);
    this.updateSummary(child.summary, value, historical);
    if (historical) {
      traceNativeToolCompletion(scope, update, 'history_suppressed');
      return;
    }
    this.changed(child.summary.id, 'updated');
    if (value.sessionUpdate === 'tool_call' || value.sessionUpdate === 'tool_call_update') {
      traceNativeToolCompletion(scope, update, 'forwarded');
      this.callbacks.onSubagentToolUpdate?.(child.summary.id, value);
    }
  }

  private traceScope(sessionId: string, subagentId?: string) {
    return { provider: this.provider, rootSessionId: this.rootSessionId, sessionId, subagentId };
  }

  private appendTurn(child: ChildSession, value: SubagentTranscriptUpdate): void {
    const directed =
      value.sessionUpdate === 'session_message' || value.sessionUpdate === 'session_message_chunk';
    const assignedTurn = directed ? child.directedMessages.get(value.messageId) : undefined;
    if (assignedTurn) {
      this.storeTurnUpdate(child, assignedTurn, value);
      return;
    }
    const user = value.sessionUpdate === 'user_message_chunk';
    const incoming =
      value.sessionUpdate === 'session_message' && value.senderSessionId !== child.activeSessionId;
    if (child.pendingPrompt && (user || incoming)) {
      child.turns = [];
      child.directedMessages.clear();
      child.turnOffset = 0;
      child.transcriptBytes = 0;
      child.discardingTurn = false;
      child.previousUserChunk = undefined;
    }
    child.pendingPrompt = false;
    let turn = child.turns.at(-1);
    const messageId = user ? value.messageId : undefined;
    const sameUserMessage =
      child.previousUserChunk &&
      (!(messageId && child.previousUserChunk.messageId) ||
        messageId === child.previousUserChunk.messageId);
    child.previousUserChunk = user ? { messageId } : undefined;
    if (
      child.startNewTurn ||
      !(turn || child.discardingTurn) ||
      incoming ||
      (user && !sameUserMessage)
    ) {
      turn = { updates: [], bytes: 0 };
      child.turns.push(turn);
      child.historyRevision = randomUUID();
      child.discardingTurn = false;
      child.startNewTurn = false;
    }
    if (!turn || child.discardingTurn) {
      return;
    }
    if (directed) {
      child.directedMessages.set(value.messageId, turn);
    }
    this.storeTurnUpdate(child, turn, value);
  }

  private storeTurnUpdate(
    child: ChildSession,
    turn: TranscriptTurn,
    value: SubagentTranscriptUpdate
  ): void {
    const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
    turn.updates.push(value);
    if (turn !== child.turns.at(-1)) {
      child.historyRevision = randomUUID();
    }
    turn.bytes += bytes;
    child.transcriptBytes += bytes;
    this.evictOldTurns(child);
  }

  private evictOldTurns(child: ChildSession): void {
    const currentTurn = child.turns.at(-1);
    while (
      child.turns.length > MAX_CHILD_TRANSCRIPT_TURNS ||
      child.transcriptBytes > MAX_CHILD_TRANSCRIPT_BYTES
    ) {
      const oldest = child.turns.shift();
      if (!oldest) {
        break;
      }
      for (const update of oldest.updates) {
        if (
          (update.sessionUpdate === 'session_message' ||
            update.sessionUpdate === 'session_message_chunk') &&
          child.directedMessages.get(update.messageId) === oldest
        ) {
          child.directedMessages.delete(update.messageId);
        }
      }
      child.transcriptBytes -= oldest.bytes;
      child.turnOffset += 1;
      child.historyRevision = randomUUID();
      // Never retain a partial turn with orphaned tool results after its beginning was evicted.
      if (oldest === currentTurn) {
        child.discardingTurn = true;
      }
    }
  }

  private updateSummary(
    summary: SubagentSummary,
    value: SubagentTranscriptUpdate,
    historical: boolean
  ): void {
    summary.updatedAt = historical ? null : new Date().toISOString();
    if (value.sessionUpdate === 'session_message') {
      const text = value.content
        ?.flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('');
      if (text?.trim()) {
        summary.latestActivity = text.slice(-500);
      }
    } else if ('content' in value && record(value.content)?.type === 'text') {
      const text = record(value.content)?.text;
      if (typeof text === 'string') {
        if (text.trim()) {
          summary.latestActivity = text.slice(-500);
        }
        if (value.sessionUpdate === 'agent_message_chunk') {
          summary.resultPreview = `${summary.resultPreview ?? ''}${text}`.slice(-500);
        }
      }
    } else if ('title' in value && typeof value.title === 'string') {
      summary.latestActivity = value.title.slice(-500);
    }
  }

  private childId(sessionId: string): string {
    return this.callbacks.groupCodexGenerations ? getSubagentThreadId(sessionId) : sessionId;
  }

  private observationTimestamp(): string | null {
    // Native lifecycle updates omit provider timestamps. Replaying them must not
    // manufacture fresh timeline activity at the time the workspace is opened.
    return this.replayingHistory ? null : new Date().toISOString();
  }

  private isCurrentTaskOwner(sessionId: string): boolean {
    if (sessionId === this.rootSessionId) {
      return true;
    }
    const child = this.children.get(this.childId(sessionId));
    return (
      child?.activeSessionId === sessionId && child.summary.status === 'running' && !child.replayed
    );
  }

  private trackTask(sessionId: string, update: Record<string, unknown>): void {
    const parsed = taskSchema.safeParse(update);
    const rootSessionId = this.rootSessionId;
    if (!(parsed.success && rootSessionId)) {
      return;
    }
    const key = JSON.stringify([sessionId, parsed.data.asyncTaskId]);
    const previous = this.activeTasks.get(key);
    if (update.sessionUpdate === 'async_task_spawned' || parsed.data.state === 'running') {
      this.activeTasks.set(key, {
        name: parsed.data.name?.trim().slice(0, 500) || previous?.name || 'Background task',
        kind: parsed.data.taskType ? taskKind(parsed.data.taskType) : (previous?.kind ?? 'task'),
        active: true,
      });
    } else if (parsed.data.state === 'paused' && previous) {
      this.activeTasks.set(key, { ...previous, active: false });
    } else if (update.sessionUpdate === 'async_task_state_update' && parsed.data.state) {
      this.activeTasks.delete(key);
    }
    const current = this.activeTasks.get(key);
    if (
      update.sessionUpdate === 'async_task_spawned' ||
      parsed.data.canStop !== undefined ||
      !current?.active
    ) {
      this.stopControls.set(
        key,
        { kind: 'task', sessionId: rootSessionId, asyncTaskId: parsed.data.asyncTaskId },
        !this.replayingHistory &&
          this.isCurrentTaskOwner(sessionId) &&
          !!current?.active &&
          parsed.data.canStop === true,
        update.sessionUpdate === 'async_task_spawned',
        sessionId
      );
    }
    this.publishActivity();
  }

  private publishActivity(): void {
    this.workRevision++;
    if (this.replayingHistory) {
      return;
    }
    const work = this.getBackgroundWork();
    const activityKey = JSON.stringify(work);
    // Shells may be permanent preview servers; retain their details without
    // treating them as agent work after the prompt finishes.
    const active = hasAgentBackgroundWork(work);
    if (activityKey === this.activityKey) {
      return;
    }
    this.activityKey = activityKey;
    this.callbacks.onTaskStatusChanged?.(active);
  }

  private changed(subagentId: string, change: SubagentsChangedParams['change']): void {
    // Startup publishes the created/completed invalidations after history is loaded.
    // Per-chunk invalidations add no state and can overflow its bounded event buffer.
    if (this.replayingHistory && change === 'updated') {
      return;
    }
    if (this.rootSessionId) {
      this.callbacks.onSubagentsChanged?.({ sessionId: this.rootSessionId, subagentId, change });
    }
  }
}

function taskKind(taskType?: string): AcpBackgroundWork['backgroundTasks'][number]['kind'] {
  if (taskType === 'shell' || taskType === 'local_bash') {
    return 'shell';
  }
  return taskType === 'turn' ? 'turn' : 'task';
}
