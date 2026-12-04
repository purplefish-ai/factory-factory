import { useState } from 'react';
import { CopyButton } from '@/client/components/copy-button';
import {
  DisclosureChevron,
  DisclosureContent,
  DisclosureRoot,
  DisclosureTrigger,
} from '@/client/components/disclosure';
import { IconButton } from '@/client/components/icon-button';
import { StatusCallout } from '@/client/components/status-callout';
import type { AgentMessage } from '@/lib/chat-protocol';
import { cn } from '@/lib/utils';

interface SessionLifecycleMessageRendererProps {
  message: AgentMessage;
  className?: string;
}

const ERROR_REASONS = new Set(['PROVIDER_ERROR', 'UNEXPECTED_EXIT']);

function LifecycleTime({ timestamp, className }: { timestamp: string; className?: string }) {
  return (
    <time className={cn('shrink-0 whitespace-nowrap text-xs', className)} dateTime={timestamp}>
      {new Intl.DateTimeFormat(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      }).format(new Date(timestamp))}
    </time>
  );
}

/**
 * Provider errors can be long (JSON bodies, stack traces), so error rows start
 * as one line and expand inline to the full, selectable text with a Copy action.
 */
function ErrorLifecycleRow({
  text,
  timestamp,
  className,
}: {
  text: string;
  timestamp: string;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <DisclosureRoot asChild open={expanded} onOpenChange={setExpanded}>
      <StatusCallout
        tone="danger"
        data-testid="session-lifecycle-message"
        data-severity="error"
        data-expanded={expanded}
        title={expanded ? 'Error details' : undefined}
        className={cn('my-2', className)}
        action={
          <>
            <LifecycleTime timestamp={timestamp} />
            {expanded && (
              <CopyButton
                display="icon"
                text={text}
                label="Copy error"
                copiedLabel="Error copied"
                announcement="Error copied to the clipboard"
                className="shrink-0 text-destructive hover:text-destructive"
              />
            )}
            <DisclosureTrigger asChild>
              <IconButton
                size="icon-sm"
                className="shrink-0 text-destructive hover:text-destructive"
                label={expanded ? 'Collapse error' : 'Show full error'}
              >
                <DisclosureChevron />
              </IconButton>
            </DisclosureTrigger>
          </>
        }
      >
        {!expanded && (
          <p className="truncate" title={text}>
            {text}
          </p>
        )}
        <DisclosureContent asChild>
          <p className="max-h-80 overflow-y-auto rounded-sm whitespace-pre-wrap focus-ring">
            {text}
          </p>
        </DisclosureContent>
      </StatusCallout>
    </DisclosureRoot>
  );
}

export function SessionLifecycleMessageRenderer({
  message,
  className,
}: SessionLifecycleMessageRendererProps): React.JSX.Element | null {
  if (!message.lifecycle) {
    return null;
  }

  const { lifecycle } = message;
  if (ERROR_REASONS.has(lifecycle.reason)) {
    return (
      <ErrorLifecycleRow
        text={lifecycle.message}
        timestamp={lifecycle.timestamp}
        className={className}
      />
    );
  }

  // Warnings are short system copy; they wrap instead of hiding text in a tooltip.
  return (
    <StatusCallout
      tone="warning"
      data-testid="session-lifecycle-message"
      data-severity="warning"
      className={cn('my-2', className)}
      action={<LifecycleTime timestamp={lifecycle.timestamp} />}
    >
      <p>{lifecycle.message}</p>
    </StatusCallout>
  );
}
