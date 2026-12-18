import { useMemo } from 'react';
import { useReconcileSessionTargetStops } from '@/client/features/session-controls';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { GroupedMessageItem } from '@/lib/chat-protocol';
import {
  isStreamEventMessage,
  isToolSequence,
  QUEUED_MESSAGE_ORDER_BASE,
} from '@/lib/chat-protocol';
import { PR_EVENT_MESSAGE_ID_PREFIX } from '@/shared/pr-monitoring';
import { GroupedMessageItemRenderer } from './agent-activity';
import { mergeRepeatedError } from './repeated-errors';
import { SessionActivityIndicator } from './session-activity-indicator';
import { IdentifiedPlanPanels, TodoPanel } from './todo-panel';
import type { TranscriptDisplayProps } from './transcript-display.types';
import { useTodoTracker } from './use-todo-tracker';

function isThinkingStart(item: GroupedMessageItem) {
  if (isToolSequence(item) || !item.message || !isStreamEventMessage(item.message)) {
    return false;
  }
  const event = item.message.event;
  return event?.type === 'content_block_start' && event.content_block.type === 'thinking';
}

function classifyPRUpdate(item: GroupedMessageItem, queuedIds?: ReadonlySet<string>) {
  if (
    isToolSequence(item) ||
    !(item.message?.type === 'pr_update' || item.id.startsWith(PR_EVENT_MESSAGE_ID_PREFIX))
  ) {
    return null;
  }
  if (item.message?.prDeliveryState === 'cancelled') {
    return 'cancelled';
  }
  return queuedIds?.has(item.id) ? 'queued' : null;
}

export function useTranscriptLayout(props: TranscriptDisplayProps, hasHeader: boolean) {
  return useMemo(() => {
    let queuedPRUpdate: GroupedMessageItem | undefined;
    const messages: GroupedMessageItem[] = [];
    const keys = hasHeader ? ['transcript:header'] : [];
    let lastThinkingMessageId: string | null = null;
    // Track only the small set of outstanding sends. Even history hidden
    // during hydration can confirm one, so reconcile before filtering.
    const pendingMessageIds = new Set(props.pendingMessages?.keys());
    for (const item of props.messages) {
      if (pendingMessageIds.size) {
        pendingMessageIds.delete(item.id);
      }
      if (props.loadingSession && !props.queuedMessageIds?.has(item.id)) {
        continue;
      }
      const prState = classifyPRUpdate(item, props.queuedMessageIds);
      if (prState === 'queued') {
        queuedPRUpdate ??= item;
      }
      if (prState !== null) {
        continue;
      }
      if (isThinkingStart(item)) {
        lastThinkingMessageId = item.id;
      }
      if (mergeRepeatedError(messages, item)) {
        continue;
      }
      messages.push(item);
      keys.push(item.id);
    }
    for (const id of pendingMessageIds) {
      const content = props.pendingMessages?.get(id);
      if (!content || (content.sessionId && content.sessionId !== props.sessionId)) {
        pendingMessageIds.delete(id);
        continue;
      }
      keys.push(id);
      messages.push({
        id,
        source: 'user',
        text: content.text,
        attachments: content.attachments,
        timestamp: new Date().toISOString(),
        order: QUEUED_MESSAGE_ORDER_BASE + messages.length,
      });
    }
    if (!messages.length) {
      keys.push('transcript:status');
    }
    return {
      messages,
      queuedPRUpdate,
      pendingMessageIds,
      lastThinkingMessageId,
      keys,
      headerOffset: hasHeader ? 1 : 0,
    };
  }, [
    props.messages,
    props.pendingMessages,
    props.sessionId,
    props.loadingSession,
    props.queuedMessageIds,
    hasHeader,
  ]);
}

function getStartupLabel(props: TranscriptDisplayProps) {
  if (props.initBanner?.kind === 'info') {
    return props.initBanner.message;
  }
  return props.loadingSession ? 'Loading session…' : (props.startingLabel ?? 'Starting agent…');
}

export function TranscriptStartupIndicator({
  props,
  label,
}: {
  props: TranscriptDisplayProps;
  label?: string;
}) {
  return (
    <div className="flex items-center gap-2 text-muted-foreground py-4">
      <Spinner aria-hidden="true" />
      <span className="text-sm">{label ?? getStartupLabel(props)}</span>
      {props.initBanner?.kind === 'info' && props.onViewSetupOutput && (
        <Button
          type="button"
          variant="link"
          size="inline"
          className="pointer-events-auto"
          onClick={props.onViewSetupOutput}
        >
          View setup output
        </Button>
      )}
    </div>
  );
}

export function TranscriptTail({
  props,
  queuedPRUpdate,
  hasVisibleMessages,
}: {
  hasVisibleMessages: boolean;
  props: TranscriptDisplayProps;
  queuedPRUpdate?: GroupedMessageItem;
}) {
  const { work, running, loadingSession, initBanner } = props;
  useReconcileSessionTargetStops(props.controlSessionId, 'task', work?.backgroundTasks);
  const todoState = useTodoTracker(
    props.messages,
    props.acpPlan,
    !props.acpPlans?.supersedesLegacyChecklist
  );
  const visiblePlans = props.acpPlans?.plans.some((plan) =>
    plan.type === 'items' ? plan.entries.length > 0 : plan.content.trim().length > 0
  );
  const background = Boolean(
    work && (work.backgroundTasks.length || work.runningSubagents || work.activeGoals)
  );
  const initializing = initBanner?.kind === 'info';
  const starting = props.startingSession && !running && !loadingSession && !initializing;
  const idleEmpty =
    todoState.todos.length === 0 &&
    !visiblePlans &&
    !hasVisibleMessages &&
    !running &&
    !background &&
    !initializing &&
    !starting &&
    !props.subagentTimelineError &&
    !loadingSession;
  return (
    <>
      {idleEmpty && (
        <div className="py-12 text-center text-muted-foreground">
          <p className="text-lg font-medium">Ready to start</p>
          <p className="text-sm">Send a message to start the agent and begin your conversation.</p>
        </div>
      )}
      {props.subagentTimelineError && (
        <div role="status" className="flex items-center gap-2 py-1 text-sm text-muted-foreground">
          <span className="min-w-0">{props.subagentTimelineError.message}</span>
          <Button
            type="button"
            variant="link"
            size="inline"
            onClick={props.subagentTimelineError.onRetry}
            className="shrink-0"
          >
            Retry
          </Button>
        </div>
      )}
      {!loadingSession && (
        <>
          <TodoPanel todoState={todoState} />
          {props.acpPlans && <IdentifiedPlanPanels plans={props.acpPlans.plans} />}
        </>
      )}
      {(initializing || loadingSession || starting) && <TranscriptStartupIndicator props={props} />}
      {(running || background) && (
        <SessionActivityIndicator
          sessionId={props.sessionId}
          work={work}
          controlSessionId={props.controlSessionId}
          runningSubagentIconIndices={props.runningSubagentIconIndices}
          showThinking={!props.hideThinkingIndicator}
          latestThinking={props.latestThinking}
          runningSubagentList={props.runningSubagentList}
          onOpenSingleSubagent={props.onOpenSingleSubagent}
        />
      )}
      {queuedPRUpdate && <GroupedMessageItemRenderer item={queuedPRUpdate} isQueued />}
    </>
  );
}

export type TranscriptLayout = ReturnType<typeof useTranscriptLayout>;
