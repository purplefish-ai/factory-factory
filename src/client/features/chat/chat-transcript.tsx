import { ArrowDownIcon } from '@phosphor-icons/react/dist/csr/ArrowDown';
import { memo, type ReactNode, useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { SessionHookActivity } from '@/shared/acp-protocol/runtime-observation';
import type { PendingRequestType } from '@/shared/pending-request-types';
import { StickyUserMessage } from './sticky-user-message';
import { ThinkingFooter } from './thinking-footer';
import type { TranscriptDisplayProps } from './transcript-display.types';
import { TranscriptHistoryHeader } from './transcript-history-header';
import { TranscriptStartupIndicator, useTranscriptLayout } from './transcript-layout';
import { TranscriptRows } from './transcript-rows';
import type { TranscriptScrollOptions } from './transcript-scroll.types';
import type { TranscriptHistoryControls } from './use-transcript-history';
import { useTranscriptScroll } from './use-transcript-scroll';

export interface ChatTranscriptProps extends TranscriptDisplayProps {
  scroll: TranscriptScrollOptions;
  /** Reserve a thinking preview outside the scroller, directly above the composer. */
  thinkingInFooter?: boolean;
  /** Show context compaction in the thinking footer. */
  isCompacting?: boolean;
  activeHook?: SessionHookActivity;
  /** A request blocking the agent on the user; the footer says so instead of "working". */
  pendingRequestType?: PendingRequestType | null;
  asyncQuestion?: boolean;
  header?: ReactNode;
  history?: TranscriptHistoryControls;
  label?: string;
  contentClassName?: string;
}

function TranscriptInstance({
  scroll,
  thinkingInFooter = false,
  isCompacting = false,
  activeHook,
  pendingRequestType = null,
  asyncQuestion,
  header: banner,
  history,
  label = 'Conversation',
  contentClassName,
  ...props
}: ChatTranscriptProps) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const display = {
    ...props,
    hideThinkingIndicator: thinkingInFooter || props.hideThinkingIndicator,
    loadingSession: props.loadingSession || !scroll.ready,
  };
  const autonomousTurn = props.work?.backgroundTasks.some((task) => task.kind === 'turn') ?? false;
  const thinkingActive =
    !display.loadingSession &&
    (props.running || autonomousTurn) &&
    (props.work?.promptInFlight !== false || autonomousTurn);
  // Keep the row identity stable while paging; only its contents change.
  const header = history ? (
    <>
      {banner}
      <TranscriptHistoryHeader history={history} />
    </>
  ) : (
    banner
  );
  const layout = useTranscriptLayout(display, Boolean(header));
  const { engine, totalSize, state, initialPositionResolved, jumpToLatest, jumpToMessage } =
    useTranscriptScroll(
      viewport,
      layout.keys,
      { ...scroll, history, ready: !display.loadingSession },
      Boolean(history),
      layout.messages
    );
  const positioningInitialRows =
    !display.loadingSession && layout.messages.length > 0 && !initialPositionResolved;
  useEffect(() => {
    if (
      !(viewport && history) ||
      history.status !== 'idle' ||
      history.enabled === false ||
      state.phase !== 'ready' ||
      !scroll.active ||
      display.loadingSession
    ) {
      return;
    }
    const loadNearTop = () => {
      if (viewport.scrollTop < 400) {
        history.loadOlder();
      }
    };
    loadNearTop();
    viewport.addEventListener('scroll', loadNearTop, { passive: true });
    return () => viewport.removeEventListener('scroll', loadNearTop);
  }, [viewport, history, state.phase, scroll.active, display.loadingSession]);
  return (
    <div className="flex flex-1 min-h-24 h-full min-w-0 flex-col">
      <div className="relative flex-1 min-h-0">
        <div
          ref={setViewport}
          data-testid="transcript-viewport"
          role="log"
          aria-label={label}
          className="h-full overflow-y-auto min-w-0"
          // TanStack performs above-viewport compensation, so CSS anchoring is off.
          style={{ overflowAnchor: 'none' }}
        >
          <TranscriptRows
            display={display}
            layout={layout}
            engine={engine}
            totalSize={totalSize}
            positioningInitialRows={positioningInitialRows}
            header={header}
            contentClassName={contentClassName}
          />
        </div>
        {positioningInitialRows && (
          <div className="pointer-events-none absolute inset-x-0 top-0 px-4 py-4">
            <TranscriptStartupIndicator props={display} label="Preparing messages…" />
          </div>
        )}
        <StickyUserMessage
          viewport={viewport}
          engine={engine}
          messages={layout.messages}
          headerOffset={layout.headerOffset}
          queuedMessageIds={props.queuedMessageIds}
          pendingMessageIds={layout.pendingMessageIds}
          enabled={
            scroll.active && scroll.ready && !display.loadingSession && state.phase === 'ready'
          }
          onJump={jumpToMessage}
        />
        {state.intent === 'reading' && scroll.ready && !positioningInitialRows && viewport && (
          <ScrollToBottom viewport={viewport} jumpToLatest={jumpToLatest} />
        )}
      </div>
      {thinkingInFooter && (
        <ThinkingFooter
          active={thinkingActive}
          activeHook={display.loadingSession ? undefined : activeHook}
          isCompacting={isCompacting && !display.loadingSession}
          latestThinking={props.latestThinking}
          waitingFor={pendingRequestType}
          asyncQuestion={asyncQuestion}
        />
      )}
    </div>
  );
}

/** Identity includes workspace, session and surface; old engine state cannot leak. */
export const ChatTranscript = memo(function ChatTranscript(props: ChatTranscriptProps) {
  return <TranscriptInstance key={props.scroll.identity} {...props} />;
});

// Only this control depends on the distance to the bottom. A clamped scroll
// position after a resize must not change the transcript's reading intent.
export function ScrollToBottom({
  viewport,
  jumpToLatest,
}: {
  viewport: HTMLDivElement;
  jumpToLatest: () => void;
}) {
  const [visible, setVisible] = useState(false);
  const update = useCallback(() => {
    const height = viewport.clientHeight;
    setVisible(height > 0 && viewport.scrollHeight - height - Math.max(0, viewport.scrollTop) > 1);
  }, [viewport]);
  // Recheck after the virtual rows have committed, including height-only changes.
  useLayoutEffect(update);
  useLayoutEffect(() => {
    viewport.addEventListener('scroll', update, { passive: true });
    return () => viewport.removeEventListener('scroll', update);
  }, [viewport, update]);
  return visible ? (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 z-10 flex justify-center">
      <Button
        variant="secondary"
        size="sm"
        onClick={jumpToLatest}
        className="pointer-events-auto rounded-full"
      >
        <ArrowDownIcon />
        Scroll to bottom
      </Button>
    </div>
  ) : null;
}
