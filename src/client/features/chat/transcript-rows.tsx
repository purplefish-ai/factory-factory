import type { Virtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useCallback, useState } from 'react';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { StatusCallout } from '@/client/components/status-callout';
import { ChatImageWorkspaceContext } from '@/client/features/markdown';
import { Button } from '@/components/ui/button';
import { type GroupedMessageItem, isToolSequence } from '@/lib/chat-protocol';
import { GroupedMessageItemRenderer } from './agent-activity';
import {
  StreamingTextProvider,
  ThinkingCompletionProvider,
} from './agent-activity/message-renderers';
import {
  createToolCallExpansionKey,
  createToolSequenceExpansionKey,
  useWorkspaceToolExpansionState,
} from './agent-activity/tool-renderers/tool-expansion-state';
import { DeliveryNotice } from './delivery-notice';
import { MeasuredTranscriptRows } from './measured-transcript-rows';
import type { PromptReview } from './pending-submissions';
import type { TranscriptDisplayProps } from './transcript-display.types';
import { type TranscriptLayout, TranscriptTail } from './transcript-layout';

interface Props {
  display: TranscriptDisplayProps;
  layout: TranscriptLayout;
  engine: Virtualizer<HTMLDivElement, HTMLDivElement>;
  totalSize: number;
  positioningInitialRows?: boolean;
  header?: ReactNode;
  contentClassName?: string;
}

function TranscriptMessage({
  item,
  display,
  getExpansionState,
  setExpansionState,
}: { item: GroupedMessageItem; display: TranscriptDisplayProps } & ReturnType<
  typeof useWorkspaceToolExpansionState
>) {
  const queued = display.queuedMessageIds?.has(item.id) ?? false;
  const { onSteerQueuedMessage, onRemoveQueuedMessage } = display;
  const steer = useCallback(() => onSteerQueuedMessage?.(item.id), [onSteerQueuedMessage, item.id]);
  const remove = useCallback(
    () => onRemoveQueuedMessage?.(item.id),
    [onRemoveQueuedMessage, item.id]
  );
  return (
    <GroupedMessageItemRenderer
      item={item}
      onOpenSubagent={display.onOpenSubagent}
      isQueued={queued}
      isSteering={display.pendingSteerMessageId === item.id}
      steerDisabled={display.pendingSteerMessageId !== undefined}
      toolExpansionToken={
        display.workspaceId && isToolSequence(item)
          ? [
              getExpansionState(createToolSequenceExpansionKey(item.id), false),
              ...item.pairedCalls.map((call) =>
                getExpansionState(createToolCallExpansionKey(item.id, call.id), false)
              ),
            ].join(':')
          : undefined
      }
      onSteer={queued && onSteerQueuedMessage ? steer : undefined}
      onRemove={queued && onRemoveQueuedMessage ? remove : undefined}
      resolveWorkspaceFileLink={display.resolveWorkspaceFileLink}
      onWorkspaceFileLink={display.onWorkspaceFileLink}
      onDraftFollowup={display.onDraftFollowup}
      getToolExpansionState={display.workspaceId ? getExpansionState : undefined}
      setToolExpansionState={display.workspaceId ? setExpansionState : undefined}
    />
  );
}

/** Queued prompts render after the active response, which may still be streaming. */
function latestUnqueuedId(
  messages: GroupedMessageItem[],
  display: TranscriptDisplayProps,
  pendingIds: ReadonlySet<string>
) {
  for (let index = messages.length - 1; index >= 0; index--) {
    const id = messages[index]?.id;
    if (id !== undefined && !display.queuedMessageIds?.has(id) && !pendingIds.has(id)) {
      return id;
    }
  }
  return null;
}

function DeliveryReview({ review, hasWaiting }: { review: PromptReview; hasWaiting: boolean }) {
  const [discard, setDiscard] = useState<string>();
  const { busy, attempts, missing, hold, error } = review;
  const delivery =
    hold === 'missing' ||
    hold === 'startup' ||
    hold === 'delivery' ||
    (!hold && review.failure && !attempts.length);
  if (!delivery && !hold && !attempts.length && !missing.length && !error) {
    return null;
  }
  return (
    <section aria-label="Message delivery" className="my-3 space-y-3 text-sm">
      {error && (
        <StatusCallout tone="danger" role="alert">
          {error}
        </StatusCallout>
      )}
      {delivery ? (
        <DeliveryNotice review={review} />
      ) : review.resume && hold === 'interrupted-stop' ? (
        <StatusCallout tone="warning" title="Stop interrupted">
          <p>
            Waiting messages were cancelled. Finish stopping to send new messages. Earlier actions
            may have run.
          </p>
          <Button className="mt-2" size="sm" disabled={busy} onClick={() => void review.resume?.()}>
            Finish stop
          </Button>
        </StatusCallout>
      ) : review.resume ? (
        <StatusCallout tone="warning" title="Review paused messages">
          <p>
            {hold === 'restore'
              ? 'A backup was restored.'
              : hold === 'archive'
                ? 'This workspace was archived.'
                : 'The account or conversation changed. Switch back or cancel the waiting messages.'}{' '}
            Check the waiting messages before continuing. Resuming could duplicate earlier actions.
          </p>
          <Button className="mt-2" size="sm" disabled={busy} onClick={() => void review.resume?.()}>
            Resume waiting messages
          </Button>
        </StatusCallout>
      ) : (
        hold && (
          <p>
            {hold === 'stop'
              ? 'This chat is stopping. Wait before sending another message.'
              : 'Later messages are paused in this chat.'}
          </p>
        )
      )}
      {(attempts.length > 0 || missing.length > 0) && (
        <StatusCallout role="status" tone="warning" title="Delivery unknown">
          <p>The agent may already have acted. Sending again could duplicate those actions.</p>
          {hasWaiting && <p>Later messages are paused until you resolve this.</p>}
        </StatusCallout>
      )}
      {attempts.map((attempt) => (
        <div key={attempt.id} className="space-y-2">
          <blockquote className="border-l-2 pl-3 whitespace-pre-wrap break-words">
            {attempt.text}
          </blockquote>
          {attempt.canResolve ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void review.decide(attempt, 'continue')}
              >
                Continue without resending
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void review.decide(attempt, 'resend')}
              >
                Send again
              </Button>
            </div>
          ) : (
            <p>Waiting for the previous session activity to be resolved.</p>
          )}
        </div>
      ))}
      {missing.map((frame) => (
        <div key={frame.id} className="space-y-2">
          <p>
            The server has no record of this message. Review this local copy before sending it to
            this chat.
          </p>
          <p className="whitespace-pre-wrap break-words">{frame.text}</p>
          {frame.attachments?.map((file) => (
            <p key={file.id}>{file.name}</p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void review.replace(frame.id)}
            >
              Send again
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDiscard(frame.id)}>
              Discard local copy
            </Button>
          </div>
        </div>
      ))}
      <ConfirmDialog
        open={!busy && !!discard && missing.some((row) => row.id === discard)}
        onOpenChange={(open) => {
          if (!open) {
            setDiscard(undefined);
          }
        }}
        title="Discard this local copy?"
        description="This cannot cancel a message the agent has already received."
        confirmText="Discard local copy"
        variant="destructive"
        onConfirm={() => {
          if (discard) {
            void review.discard(discard);
            setDiscard(undefined);
          }
        }}
      />
    </section>
  );
}

/** Rendering only. The measured row includes its tail, so there is one extent. */
export function TranscriptRows({
  display,
  layout,
  engine,
  totalSize,
  positioningInitialRows,
  header,
  contentClassName,
}: Props) {
  const { getExpansionState, setExpansionState } = useWorkspaceToolExpansionState(
    display.workspaceId
  );
  // An unresolved call belongs to the interrupted turn, before the messages
  // it is blocking. A browser-only draft has no server claim, so it cannot
  // pause the queue or establish that it came before any queued message.
  const waitingIndex = display.promptReview?.attempts.length
    ? layout.messages.findIndex(
        ({ id }) => display.queuedMessageIds?.has(id) || layout.pendingMessageIds.has(id)
      )
    : -1;
  const review = display.promptReview && (
    <DeliveryReview review={display.promptReview} hasWaiting={waitingIndex !== -1} />
  );
  const tail = (
    <>
      {waitingIndex === -1 && review}
      <TranscriptTail
        props={display}
        queuedPRUpdate={layout.queuedPRUpdate}
        hasVisibleMessages={
          layout.messages.length > 0 ||
          !!layout.queuedPRUpdate ||
          !!display.promptReview?.attempts.length ||
          !!display.promptReview?.missing.length ||
          !!display.promptReview?.failure ||
          !!display.promptReview?.hold ||
          !!display.promptReview?.error
        }
      />
    </>
  );
  const content = (index: number) => {
    if (layout.headerOffset && index === 0) {
      return header;
    }
    const messageIndex = index - layout.headerOffset;
    const item = layout.messages[messageIndex];
    if (!item) {
      return tail;
    }
    return (
      <>
        {messageIndex === waitingIndex && review}
        <TranscriptMessage
          item={item}
          display={display}
          getExpansionState={getExpansionState}
          setExpansionState={setExpansionState}
        />
        {layout.pendingMessageIds.has(item.id) && (
          <div role="status" className="mb-4 text-xs text-muted-foreground">
            Sending…
          </div>
        )}
        {messageIndex === layout.messages.length - 1 && tail}
      </>
    );
  };
  const streamingMessageId = display.running
    ? latestUnqueuedId(layout.messages, display, layout.pendingMessageIds)
    : null;
  return (
    <ChatImageWorkspaceContext value={display.workspaceId}>
      <ThinkingCompletionProvider
        lastThinkingMessageId={layout.lastThinkingMessageId}
        running={display.running}
      >
        <StreamingTextProvider streamingMessageId={streamingMessageId}>
          {display.loadingSession ? (
            <div className="px-4 py-4">
              {layout.keys.map((key, index) => (
                <div key={key} className={contentClassName}>
                  {content(index)}
                </div>
              ))}
            </div>
          ) : (
            <MeasuredTranscriptRows
              engine={engine}
              totalSize={totalSize}
              positioningInitialRows={positioningInitialRows}
              contentClassName={contentClassName}
              itemAt={(index) => layout.messages[index - layout.headerOffset]}
              content={content}
            />
          )}
        </StreamingTextProvider>
      </ThinkingCompletionProvider>
    </ChatImageWorkspaceContext>
  );
}
