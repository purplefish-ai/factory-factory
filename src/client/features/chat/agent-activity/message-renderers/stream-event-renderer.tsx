import { BrainIcon } from '@phosphor-icons/react/dist/csr/Brain';
import { memo } from 'react';
import { StatusCallout } from '@/client/components/status-callout';
import { CompactBoundaryIndicator } from '@/client/features/chat/compact-boundary-indicator';
import { MarkdownRenderer } from '@/client/features/markdown';
import { Spinner } from '@/components/ui/spinner';
import type { AgentMessage, AgentStreamEvent, ContentBlockDelta } from '@/lib/chat-protocol';
import { isTextContent, isThinkingContent } from '@/lib/chat-protocol';
import { cn } from '@/lib/utils';
import { formatModelLabel } from '@/shared/session-option-labels';
import { useIsTextStreaming } from './streaming-text-context';
import { useIsThinkingInProgress } from './thinking-completion-context';

// =============================================================================
// Stream Event Renderer
// =============================================================================

interface StreamEventRendererProps {
  event: AgentStreamEvent;
  /** The ID of the ChatMessage containing this event (for thinking completion tracking) */
  messageId?: string;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
}

/**
 * Renders a stream event, handling different event types.
 */
export const StreamEventRenderer = memo(function StreamEventRenderer({
  event,
  messageId,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
}: StreamEventRendererProps) {
  switch (event.type) {
    case 'content_block_start': {
      const block = event.content_block;
      if (isTextContent(block)) {
        return (
          <TextRenderer
            assistantFileCitations
            text={block.text}
            messageId={messageId}
            className={className}
            resolveWorkspaceFileLink={resolveWorkspaceFileLink}
            onWorkspaceFileLink={onWorkspaceFileLink}
          />
        );
      }
      if (isThinkingContent(block)) {
        return (
          <ThinkingRenderer
            text={block.thinking}
            messageId={messageId}
            className={className}
            resolveWorkspaceFileLink={resolveWorkspaceFileLink}
            onWorkspaceFileLink={onWorkspaceFileLink}
          />
        );
      }
      // Tool use blocks are handled by ToolInfoRenderer
      return null;
    }

    case 'content_block_delta':
      return <StreamDeltaRenderer delta={event.delta} className={className} />;

    case 'message_start':
    case 'message_delta':
    case 'message_stop':
    case 'content_block_stop':
      // These are structural events, no need to render
      return null;

    default:
      return null;
  }
});

// =============================================================================
// Stream Delta Renderer
// =============================================================================

interface StreamDeltaRendererProps {
  delta: ContentBlockDelta;
  className?: string;
}

/**
 * Renders a stream delta (partial content update).
 */
export const StreamDeltaRenderer = memo(function StreamDeltaRenderer({
  delta,
  className,
}: StreamDeltaRendererProps) {
  if (delta.type === 'text_delta') {
    return <span className={cn('', className)}>{delta.text}</span>;
  }

  if (delta.type === 'thinking_delta') {
    return null;
  }

  return null;
});

// =============================================================================
// Text Renderer
// =============================================================================

export interface TextRendererProps {
  assistantFileCitations?: boolean;
  text: string;
  /** The ID of the ChatMessage containing this text (to detect the streaming reply) */
  messageId?: string;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
}

/**
 * Renders text content with full markdown support. While the message is
 * streaming, Markdown renders with word fades. The chat state's stream-delta
 * coalescer paces streaming text updates, so each update renders directly.
 */
export const TextRenderer = memo(function TextRenderer({
  assistantFileCitations,
  text,
  messageId,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
}: TextRendererProps) {
  const streaming = useIsTextStreaming(messageId);
  return (
    <MarkdownRenderer
      content={text}
      assistantFileCitations={assistantFileCitations}
      streaming={streaming}
      className={className}
      resolveWorkspaceFileLink={resolveWorkspaceFileLink}
      onWorkspaceFileLink={onWorkspaceFileLink}
    />
  );
});

// =============================================================================
// Thinking Renderer
// =============================================================================

interface ThinkingRendererProps {
  text: string;
  /** The ID of the ChatMessage containing this thinking block (for completion tracking) */
  messageId?: string;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
}

/**
 * Renders thinking/reasoning content.
 * Only shows animated spinner when the thinking is actively in progress.
 * Completion is inferred from the chat context:
 * - If there's subsequent content after this thinking block, it's complete
 * - Only the last thinking block (while agent is running) shows animation
 */
export const ThinkingRenderer = memo(function ThinkingRenderer({
  text,
  messageId,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
}: ThinkingRendererProps) {
  const isInProgress = useIsThinkingInProgress(messageId);

  return (
    <div
      className={cn(
        'rounded-md border border-dashed border-muted-foreground/30 bg-muted/30 p-2',
        className
      )}
    >
      <div className="flex items-center gap-1 text-xs text-muted-foreground mb-1">
        {isInProgress ? (
          <Spinner aria-hidden="true" className="size-3" />
        ) : (
          <BrainIcon aria-hidden="true" className="size-3" />
        )}
        <span>Thinking</span>
      </div>
      <MarkdownRenderer
        content={text}
        className="text-muted-foreground"
        resolveWorkspaceFileLink={resolveWorkspaceFileLink}
        onWorkspaceFileLink={onWorkspaceFileLink}
      />
    </div>
  );
});

// =============================================================================
// Error Renderer
// =============================================================================

interface ErrorRendererProps {
  message: AgentMessage;
  className?: string;
}

/**
 * Renders an error message.
 */
export const ErrorRenderer = memo(function ErrorRenderer({
  message,
  className,
}: ErrorRendererProps) {
  const errorText = message.error || 'An unknown error occurred';

  return (
    <StatusCallout tone="danger" className={className}>
      {errorText}
    </StatusCallout>
  );
});

// =============================================================================
// System Message Renderer
// =============================================================================

interface SystemMessageRendererProps {
  message: AgentMessage;
  className?: string;
}

/**
 * Renders system messages (init, status, compact_boundary, hook events, etc.).
 */
export const SystemMessageRenderer = memo(function SystemMessageRenderer({
  message,
  className,
}: SystemMessageRendererProps) {
  switch (message.subtype) {
    case 'init':
      // System init messages with tools - optional display
      if (message.tools) {
        return (
          <div className={cn('text-xs text-muted-foreground', className)}>
            <span>Session initialized with {message.tools.length} tools</span>
            {message.model && (
              <span className="ml-2">Model: {formatModelLabel(message.model)}</span>
            )}
          </div>
        );
      }
      return null;

    case 'status':
      // Status messages are handled by the reducer - no visual rendering needed
      return null;

    case 'session_message':
      return message.text ? (
        <div className={cn('space-y-1', className)}>
          <div className="text-xs font-medium text-muted-foreground">Message between sessions</div>
          <div className="break-words whitespace-pre-wrap text-sm">{message.text}</div>
        </div>
      ) : null;

    case 'compact_boundary':
      // Render the compact boundary indicator
      return <CompactBoundaryIndicator className={className} />;

    case 'hook_started':
    case 'hook_response':
      // Provider transcripts can contain hook system messages; they have no visual rendering.
      return null;

    default:
      // Unknown system messages - don't render
      return null;
  }
});

// =============================================================================
// Result Renderer
// =============================================================================

interface ResultRendererProps {
  message: AgentMessage;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
}

/**
 * Renders a result message, typically showing completion info.
 * Uses markdown rendering to match history-loaded message display.
 */
export const ResultRenderer = memo(function ResultRenderer({
  message,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
}: ResultRendererProps) {
  // Result messages often just indicate completion; we may not need to render them visibly
  // But if there's result content, show it with proper markdown formatting
  if (message.result && typeof message.result === 'string') {
    return (
      <MarkdownRenderer
        assistantFileCitations
        content={message.result}
        className={className}
        resolveWorkspaceFileLink={resolveWorkspaceFileLink}
        onWorkspaceFileLink={onWorkspaceFileLink}
      />
    );
  }

  // Don't render empty result messages
  return null;
});
