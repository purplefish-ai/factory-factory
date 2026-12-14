import { useEffect, useState } from 'react';
import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import {
  formatHookDuration,
  type SessionHookActivity,
} from '@/shared/acp-protocol/runtime-observation';
import type { PendingRequestType } from '@/shared/pending-request-types';
import { LoadingIndicator } from './agent-activity';
import { formatThinkingText, getLatestThinkingParagraph } from './thinking-preview';

const footerClassName = 'h-8 min-h-[var(--touch-target-size,2rem)] shrink-0 min-w-0 px-4';

/** Replaces the spinner while the agent is blocked on the user. */
function WaitingForUser({
  type,
  asyncQuestion,
}: {
  type: PendingRequestType;
  asyncQuestion?: boolean;
}) {
  const request = getPendingRequestPresentation(type);
  return (
    <div data-testid="thinking-footer" data-waiting-for={type} className={footerClassName}>
      <div
        role="status"
        className={cn(
          'flex h-full min-w-0 items-center gap-2 text-sm leading-normal',
          getStatusToneStyle('attention').text
        )}
      >
        <PendingRequestIcon type={type} className="size-4" />
        <span className="truncate">
          {asyncQuestion ? 'Question open, still working' : request.waitingText}
        </span>
      </div>
    </div>
  );
}

function RunningHook({ hook }: { hook: SessionHookActivity }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);

  const label = `Running ${hook.eventName} hook`;
  const text = hook.statusMessage ? `${label} · ${hook.statusMessage}` : label;
  return (
    <div data-testid="thinking-footer" className={footerClassName}>
      <div className="flex h-full min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <Spinner aria-hidden="true" className="shrink-0" />
        <span role="status" className="min-w-0 truncate" title={text}>
          {text}
        </span>
        <span className="shrink-0 tabular-nums">{formatHookDuration(now - hook.startedAtMs)}</span>
      </div>
    </div>
  );
}

/** Always occupies one line; activity changes cannot resize the transcript viewport. */
export function ThinkingFooter({
  active,
  isCompacting = false,
  latestThinking,
  activeHook,
  waitingFor = null,
  asyncQuestion,
}: {
  active: boolean;
  isCompacting?: boolean;
  latestThinking?: string | null;
  activeHook?: SessionHookActivity;
  /** The request the agent is blocked on; shown instead of "Agent is working". */
  waitingFor?: PendingRequestType | null;
  asyncQuestion?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if ((!active || isCompacting || waitingFor || activeHook) && open) {
    setOpen(false);
  }
  if (isCompacting) {
    return (
      <div data-testid="thinking-footer" className={footerClassName}>
        <div role="status" className="flex h-full items-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" />
          <span>Compacting</span>
        </div>
      </div>
    );
  }
  if (active && waitingFor) {
    return <WaitingForUser type={waitingFor} asyncQuestion={asyncQuestion} />;
  }
  if (activeHook) {
    return <RunningHook key={activeHook.startedAtMs} hook={activeHook} />;
  }
  const latestParagraph = getLatestThinkingParagraph(latestThinking);
  return (
    <div data-testid="thinking-footer" className={footerClassName}>
      <div
        inert={!active}
        className={cn(
          'h-full transition-opacity duration-150 motion-reduce:transition-none',
          active ? 'opacity-100' : 'pointer-events-none opacity-0'
        )}
      >
        <span role="status" className="sr-only">
          {active ? 'Agent is working' : ''}
        </span>
        <Popover open={active && open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={!active}
              tabIndex={active ? 0 : -1}
              aria-label="Show thinking preview"
              className="block h-full w-full min-w-0 rounded-sm text-left focus-ring"
            >
              <LoadingIndicator latestReasoning={latestParagraph} singleLine plainText />
            </button>
          </PopoverTrigger>
          <PopoverContent
            onCloseAutoFocus={(event) => {
              if (!active) {
                event.preventDefault();
              }
            }}
            side="top"
            align="start"
            aria-label="Thinking preview"
            className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words text-sm motion-reduce:animate-none"
          >
            {formatThinkingText(latestThinking) || 'Agent is working…'}
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
