import { type ErrorInfo, lazy, type LazyExoticComponent, memo, Suspense } from 'react';
import { ErrorBoundary } from '@/client/error-boundary';
import { ToolInfoRenderer } from '@/client/features/chat/agent-activity/tool-renderers';
import { formatThinkingText } from '@/client/features/chat/thinking-preview';
import { Spinner } from '@/components/ui/spinner';
import type { AgentMessage } from '@/lib/chat-protocol';
import {
  extractTextFromMessage,
  isThinkingContent,
  isToolResultMessage,
  isToolUseMessage,
} from '@/lib/chat-protocol';
import { cn } from '@/lib/utils';
import { ProviderNoticeRenderer } from './provider-notice-renderer';
import { QuestionResponseRenderer } from './question-response-renderer';
import { SessionLifecycleMessageRenderer } from './session-lifecycle-message-renderer';
import {
  ErrorRenderer,
  ResultRenderer,
  StreamEventRenderer,
  SystemMessageRenderer,
  TextRenderer,
  ThinkingRenderer,
} from './stream-event-renderer';

class WidgetModuleError extends Error {
  constructor(
    readonly resetAttempt: () => void,
    cause: unknown
  ) {
    super('Unable to load the agent widget renderer', { cause });
  }
}

type WidgetRenderer = typeof import('./widget-surface-renderer').WidgetSurfaceRenderer;

function lazyWidgetRenderer(): LazyExoticComponent<WidgetRenderer> {
  const renderer = lazy(() =>
    import('./widget-surface-renderer').then(
      ({ WidgetSurfaceRenderer }) => ({ default: WidgetSurfaceRenderer }),
      (cause: unknown) => {
        throw new WidgetModuleError(() => {
          if (WidgetSurfaceRenderer === renderer) {
            WidgetSurfaceRenderer = lazyWidgetRenderer();
          }
        }, cause);
      }
    )
  );
  return renderer;
}
let WidgetSurfaceRenderer = lazyWidgetRenderer();

class WidgetErrorBoundary extends ErrorBoundary {
  override componentDidCatch(error: unknown, info: ErrorInfo) {
    // React.lazy retains rejected imports. Reset after this row has committed
    // its fallback so only a subsequent mount tries the import again.
    if (error instanceof WidgetModuleError) {
      error.resetAttempt();
    }
    super.componentDidCatch(error, info);
  }
}

// =============================================================================
// Assistant Message Renderer
// =============================================================================

interface AssistantMessageRendererProps {
  message: AgentMessage;
  /** The ID of the ChatMessage containing this AgentMessage (for thinking completion tracking) */
  messageId?: string;
  className?: string;
  resolveWorkspaceFileLink?: (href: string) => string | null;
  onWorkspaceFileLink?: (path: string) => void;
  onDraftFollowup?: (text: string) => void;
}

function renderTranscriptCard({
  message,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
  onDraftFollowup,
}: AssistantMessageRendererProps) {
  if (message.type === 'session_lifecycle') {
    return <SessionLifecycleMessageRenderer message={message} className={className} />;
  }

  if (message.type === 'session_notice') {
    return <ProviderNoticeRenderer notice={message.notice} className={className} />;
  }

  if (message.type === 'widget_surface') {
    const fallback = (
      <p className="m-0 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">
        {message.widget.fallback}
      </p>
    );
    return (
      <div className={className}>
        <WidgetErrorBoundary key={message.widget.publicationId} fallback={fallback}>
          <Suspense fallback={fallback}>
            <WidgetSurfaceRenderer widget={message.widget} onDraftFollowup={onDraftFollowup} />
          </Suspense>
        </WidgetErrorBoundary>
      </div>
    );
  }

  if (message.type === 'question_response') {
    return (
      <QuestionResponseRenderer
        message={message}
        className={className}
        resolveWorkspaceFileLink={resolveWorkspaceFileLink}
        onWorkspaceFileLink={onWorkspaceFileLink}
      />
    );
  }

  return null;
}

/**
 * Renders an assistant message, handling different message types.
 */
export const AssistantMessageRenderer = memo(function AssistantMessageRenderer({
  message,
  messageId,
  className,
  resolveWorkspaceFileLink,
  onWorkspaceFileLink,
  onDraftFollowup,
}: AssistantMessageRendererProps) {
  const transcriptCard = renderTranscriptCard({
    message,
    className,
    resolveWorkspaceFileLink,
    onWorkspaceFileLink,
    onDraftFollowup,
  });
  if (transcriptCard) {
    return transcriptCard;
  }

  // Handle tool use/result messages
  if (isToolUseMessage(message) || isToolResultMessage(message)) {
    return <ToolCallRenderer message={message} className={className} />;
  }

  // Handle result messages with stats
  if (message.type === 'result') {
    return (
      <ResultRenderer
        message={message}
        className={className}
        resolveWorkspaceFileLink={resolveWorkspaceFileLink}
        onWorkspaceFileLink={onWorkspaceFileLink}
      />
    );
  }

  // Handle error messages
  if (message.type === 'error') {
    return <ErrorRenderer message={message} className={className} />;
  }

  // Handle stream events
  if (message.type === 'stream_event' && message.event) {
    return (
      <StreamEventRenderer
        event={message.event}
        messageId={messageId}
        className={className}
        resolveWorkspaceFileLink={resolveWorkspaceFileLink}
        onWorkspaceFileLink={onWorkspaceFileLink}
      />
    );
  }

  if (message.message && Array.isArray(message.message.content)) {
    const contentItems = message.message.content;
    const firstContent = contentItems[0];
    if (contentItems.length === 1 && firstContent && isThinkingContent(firstContent)) {
      return (
        <ThinkingRenderer
          text={firstContent.thinking}
          messageId={messageId}
          className={className}
          resolveWorkspaceFileLink={resolveWorkspaceFileLink}
          onWorkspaceFileLink={onWorkspaceFileLink}
        />
      );
    }
  }

  // Handle regular assistant/user messages with content
  const text = extractTextFromMessage(message);
  if (text) {
    return (
      <div
        className={cn('prose prose-sm dark:prose-invert max-w-none text-sm break-words', className)}
      >
        <TextRenderer
          text={text}
          messageId={messageId}
          resolveWorkspaceFileLink={resolveWorkspaceFileLink}
          onWorkspaceFileLink={onWorkspaceFileLink}
        />
      </div>
    );
  }

  // Fallback for system messages
  if (message.type === 'system') {
    return <SystemMessageRenderer message={message} className={className} />;
  }

  return null;
});

// =============================================================================
// Tool Call Renderer
// =============================================================================

interface ToolCallRendererProps {
  message: AgentMessage;
  className?: string;
}

/**
 * Renders a tool use or tool result message.
 */
export const ToolCallRenderer = memo(function ToolCallRenderer({
  message,
  className,
}: ToolCallRendererProps) {
  return (
    <div className={cn('my-1', className)}>
      <ToolInfoRenderer message={message} />
    </div>
  );
});

// =============================================================================
// Message Wrapper
// =============================================================================

interface MessageWrapperProps {
  children: React.ReactNode;
  className?: string;
}

/**
 * Wrapper component for consistent message styling.
 */
export const MessageWrapper = memo(function MessageWrapper({
  children,
  className,
}: MessageWrapperProps) {
  return (
    <div className={cn('py-1', className)}>
      <div className="max-w-full">{children}</div>
    </div>
  );
});

// =============================================================================
// Loading Indicator
// =============================================================================

interface LoadingIndicatorProps {
  singleLine?: boolean;
  /** The footer has already cleaned its paragraph in the context of the full sequence. */
  plainText?: boolean;
  latestReasoning?: string | null;
  className?: string;
}

const LOADING_TEXT_MAX_LENGTH = 200;
const LOADING_TEXT_ELLIPSIS = '...';
const LOADING_TEXT_BODY_MAX_LENGTH = LOADING_TEXT_MAX_LENGTH - LOADING_TEXT_ELLIPSIS.length;

function truncateLoadingText(input: string): string {
  if (input.length <= LOADING_TEXT_MAX_LENGTH) {
    return input;
  }

  const truncated = input.slice(0, LOADING_TEXT_BODY_MAX_LENGTH).trimEnd();
  return `${truncated}${LOADING_TEXT_ELLIPSIS}`;
}

function getLoadingText(latestReasoning: string | null | undefined, plainText: boolean): string {
  const text = plainText ? (latestReasoning ?? '') : formatThinkingText(latestReasoning);
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return 'Agent is working…';
  }

  return truncateLoadingText(normalized);
}

/**
 * Shows a loading/typing indicator when the agent is processing.
 */
export const LoadingIndicator = memo(function LoadingIndicator({
  latestReasoning = null,
  singleLine = false,
  plainText = false,
  className,
}: LoadingIndicatorProps) {
  const loadingText = getLoadingText(latestReasoning, plainText);
  return (
    <div className={cn('flex items-start gap-2 text-muted-foreground', className)}>
      <Spinner aria-hidden="true" className="mt-0.5" />
      <span
        className={cn(
          'min-w-0 flex-1 text-sm leading-normal',
          singleLine ? 'truncate' : 'break-words'
        )}
      >
        {loadingText}
      </span>
    </div>
  );
});
