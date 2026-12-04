import { useFollowOutput } from '@/client/hooks/use-follow-output';
import { cn } from '@/lib/utils';

interface FollowLogProps {
  /** The log so far; empty or null shows `emptyMessage`. */
  output: string | null | undefined;
  /** Shown in italics until output arrives, so it does not read as a log line. */
  emptyMessage: string;
  /** Sizing, spacing and borders for the scrolling element. */
  className?: string;
}

/**
 * A streamed plain-text log that follows its end while the reader is there:
 * scrolling up stops following and scrolling back to the end resumes it
 * (`useFollowOutput`). Long lines wrap.
 */
export function FollowLog({ output, emptyMessage, className }: FollowLogProps) {
  const followOutputRef = useFollowOutput();

  return (
    <div
      ref={followOutputRef}
      className={cn(
        'overflow-auto scroll-smooth bg-background p-4 font-mono text-xs text-foreground',
        className
      )}
    >
      <pre className={cn('whitespace-pre-wrap break-words', !output && 'italic')}>
        {output || emptyMessage}
      </pre>
    </div>
  );
}
