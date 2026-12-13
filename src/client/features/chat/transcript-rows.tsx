import type { Virtualizer } from '@tanstack/react-virtual';
import { type ReactNode, useCallback } from 'react';
import { ChatImageWorkspaceContext } from '@/client/features/markdown';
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
  const tail = (
    <TranscriptTail
      props={display}
      queuedPRUpdate={layout.queuedPRUpdate}
      hasVisibleMessages={layout.messages.length > 0 || !!layout.queuedPRUpdate}
    />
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
            <div
              style={{
                height: totalSize,
                position: 'relative',
                width: '100%',
                // Keep layout measurable while the first virtual window settles.
                visibility: positioningInitialRows ? 'hidden' : undefined,
              }}
            >
              {engine.getVirtualItems().map((row) => {
                const item = layout.messages[row.index - layout.headerOffset];
                return (
                  <div
                    key={row.key}
                    ref={engine.measureElement}
                    data-index={row.index}
                    data-transcript-key={row.key}
                    data-tool-sequence={item && isToolSequence(item) ? 'true' : undefined}
                    className="px-4 min-w-0"
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${row.start}px)`,
                    }}
                  >
                    <div className={contentClassName}>{content(row.index)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </StreamingTextProvider>
      </ThinkingCompletionProvider>
    </ChatImageWorkspaceContext>
  );
}
