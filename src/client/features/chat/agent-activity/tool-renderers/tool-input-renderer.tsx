import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { LightningIcon } from '@phosphor-icons/react/dist/csr/Lightning';
import type { ReactElement } from 'react';
import { memo } from 'react';
import { Disclosure } from '@/client/components/disclosure';
import { OutputBlock } from '@/client/components/output-block';
import { TodoItem } from '@/client/features/chat/todo-item';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import { Progress } from '@/components/ui/progress';
import type { ToolResultContentValue } from '@/lib/chat-protocol';
import { calculateTodoProgress } from '@/lib/todo-utils';
import {
  isCodexFileChangeToolName,
  parseCodexFileChangeToolInput,
  serializeUnknownPayload,
} from './file-change-parser';
import { CodexFileChangeRenderer } from './file-change-renderer';
import { extractCommandPreviewFromInput, isRunLikeToolName } from './tool-display-utils';
import {
  editToolInputSchema,
  parseToolInput,
  readToolInputSchema,
  taskToolInputSchema,
  todoWriteToolInputSchema,
  writeToolInputSchema,
} from './tool-input-schemas';
import {
  isWebSearchToolName,
  parseWebSearchToolInput,
  parseWebSearchToolResult,
} from './web-search-parser';

// =============================================================================
// Constants
// =============================================================================

const TOOL_INPUT_CONTENT_TRUNCATE = 5000;
const TOOL_INPUT_DIFF_TRUNCATE = 2000;

function truncateContent(content: string, maxLength: number): string {
  if (content.length <= maxLength) {
    return content;
  }
  return `${content.slice(0, maxLength)}\n… (truncated)`;
}

// =============================================================================
// Helper Components
// =============================================================================

/** Raw JSON view for unknown tools and for input that does not match its tool's schema. */
function RawToolInput({ input }: { input: Record<string, unknown> }) {
  return (
    <div className="w-0 min-w-full">
      <OutputBlock maxHeight="sm">{JSON.stringify(input, null, 2)}</OutputBlock>
    </div>
  );
}

/** A collapsed JSON value, such as the parameters a renderer does not show. */
function JsonDisclosure({ summary, value }: { summary: string; value: unknown }) {
  return (
    <Disclosure summary={summary} className="text-xs">
      <OutputBlock>{JSON.stringify(value, null, 2)}</OutputBlock>
    </Disclosure>
  );
}

/** The entries of `input` whose keys a renderer does not show on their own. */
function omitKeys(input: Record<string, unknown>, shown: readonly string[]) {
  return Object.fromEntries(Object.entries(input).filter(([key]) => !shown.includes(key)));
}

export const FilePathDisplay = memo(function FilePathDisplay({ path }: { path: string }) {
  if (!path) {
    return null;
  }

  // Extract filename from path
  const parts = path.split('/');
  const filename = parts[parts.length - 1];
  const directory = parts.slice(0, -1).join('/');

  return (
    <div className="flex items-center gap-1 text-sm min-w-0">
      <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
      <span className="text-muted-foreground truncate">{directory}/</span>
      <span className="font-medium shrink-0">{filename}</span>
    </div>
  );
});

// =============================================================================
// Task Tool Renderer
// =============================================================================

/**
 * Renders a Task tool (subagent launch) with improved formatting
 */
const TaskToolRenderer = memo(function TaskToolRenderer({
  input,
}: {
  input: Record<string, unknown>;
}) {
  const parsed = parseToolInput(taskToolInputSchema, input);
  if (!parsed) {
    return <RawToolInput input={input} />;
  }
  const { subagent_type: subagentType, description, prompt } = parsed;
  const additionalParams = omitKeys(input, ['subagent_type', 'description', 'prompt']);

  return (
    <div className="space-y-2 w-0 min-w-full">
      <div className="flex items-center gap-1.5">
        <LightningIcon className="size-4 shrink-0 text-primary" />
        <span className="font-semibold text-sm">
          {subagentType ? `${subagentType} agent` : 'Subagent'}
        </span>
      </div>
      {description && <div className="text-xs text-muted-foreground italic">{description}</div>}
      {prompt && (
        <div className="rounded-md bg-muted/50 px-2 py-1.5">
          <div className="text-2xs font-medium text-muted-foreground mb-0.5">Task</div>
          <OutputBlock tone="none" maxHeight="sm" wrap>
            {prompt}
          </OutputBlock>
        </div>
      )}
      {Object.keys(additionalParams).length > 0 && (
        <JsonDisclosure summary="Additional parameters" value={additionalParams} />
      )}
    </div>
  );
});

// =============================================================================
// TodoWrite Tool Renderer
// =============================================================================

/**
 * Renders TodoWrite tool with visual task list and progress bar
 */
const TodoWriteToolRenderer = memo(function TodoWriteToolRenderer({
  input,
}: {
  input: Record<string, unknown>;
}) {
  const parsed = parseToolInput(todoWriteToolInputSchema, input);
  if (!parsed) {
    return <RawToolInput input={input} />;
  }
  const todos = parsed.todos ?? [];

  if (todos.length === 0) {
    return <div className="text-xs text-muted-foreground">No todos</div>;
  }

  const { completedCount, totalCount, progressPercent } = calculateTodoProgress(todos);

  return (
    <div className="space-y-2 w-0 min-w-full">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">
          Task List ({completedCount}/{totalCount})
        </span>
        <span className="text-xs text-muted-foreground">{progressPercent}%</span>
      </div>
      <Progress value={progressPercent} aria-label="Task list progress" className="h-1.5" />
      <div className="space-y-1.5">
        {withOccurrenceKeys(todos, (todo) => todo.content).map(({ item: todo, key }) => (
          <TodoItem key={key} todo={todo} />
        ))}
      </div>
    </div>
  );
});

// =============================================================================
// Run Tool Renderer
// =============================================================================

/**
 * Renders Run tool calls with command-focused formatting.
 */
const RunToolRenderer = memo(function RunToolRenderer({
  input,
}: {
  input: Record<string, unknown>;
}) {
  const commandPreview = extractCommandPreviewFromInput(input);
  const commandValue = input.command;
  const invocationArgs =
    Array.isArray(commandValue) && commandValue.every((arg) => typeof arg === 'string')
      ? commandValue
      : null;
  const fallback =
    commandPreview ??
    (typeof commandValue === 'string'
      ? commandValue
      : commandValue != null
        ? JSON.stringify(commandValue, null, 2)
        : '(no command)');

  const additionalParams = omitKeys(input, ['command', 'description', 'cwd']);

  return (
    <div className="space-y-1 w-0 min-w-full">
      <OutputBlock wrap>{truncateContent(fallback, TOOL_INPUT_CONTENT_TRUNCATE)}</OutputBlock>

      {typeof input.cwd === 'string' && input.cwd.length > 0 && (
        <div className="text-2xs text-muted-foreground">cwd: {input.cwd}</div>
      )}

      {typeof input.description === 'string' && input.description.length > 0 && (
        <div className="text-2xs text-muted-foreground">{input.description}</div>
      )}

      {invocationArgs && <JsonDisclosure summary="Invocation args" value={invocationArgs} />}

      {Object.keys(additionalParams).length > 0 && (
        <JsonDisclosure summary="Additional parameters" value={additionalParams} />
      )}
    </div>
  );
});

const WebSearchToolRenderer = memo(function WebSearchToolRenderer({
  input,
  resultContent,
}: {
  input: Record<string, unknown>;
  resultContent?: ToolResultContentValue;
}) {
  const resultPayload = resultContent ? parseWebSearchToolResult(resultContent) : null;
  const payload = resultPayload ?? parseWebSearchToolInput(input);

  if (!payload) {
    return <RawToolInput input={input} />;
  }

  const queries = payload.action.queries ?? (payload.query ? [payload.query] : []);

  return (
    <div className="space-y-1 w-0 min-w-full">
      <OutputBlock wrap>{payload.query || '(query not resolved yet)'}</OutputBlock>
      <div className="text-2xs text-muted-foreground">action: {payload.action.type}</div>
      {queries.length > 0 && <JsonDisclosure summary="Queries" value={queries} />}
    </div>
  );
});

// =============================================================================
// File Tool Renderers
// =============================================================================

function ReadToolRenderer({ input }: { input: Record<string, unknown> }) {
  const parsed = parseToolInput(readToolInputSchema, input);
  if (!parsed) {
    return <RawToolInput input={input} />;
  }
  const { file_path: filePath, offset, limit } = parsed;
  return (
    <div className="space-y-1 w-0 min-w-full">
      <FilePathDisplay path={filePath ?? ''} />
      {offset != null && (
        <div className="text-xs text-muted-foreground">
          Lines {offset} - {offset + (limit || 100)}
        </div>
      )}
    </div>
  );
}

function WriteToolRenderer({ input }: { input: Record<string, unknown> }) {
  const parsed = parseToolInput(writeToolInputSchema, input);
  if (!parsed) {
    return <RawToolInput input={input} />;
  }
  return (
    <div className="space-y-1 w-0 min-w-full">
      <FilePathDisplay path={parsed.file_path ?? ''} />
      <OutputBlock maxHeight="sm">
        {truncateContent(parsed.content ?? '', TOOL_INPUT_CONTENT_TRUNCATE)}
      </OutputBlock>
    </div>
  );
}

function EditToolRenderer({ input }: { input: Record<string, unknown> }) {
  const parsed = parseToolInput(editToolInputSchema, input);
  if (!parsed) {
    return <RawToolInput input={input} />;
  }
  return (
    <div className="space-y-1 w-0 min-w-full">
      <FilePathDisplay path={parsed.file_path ?? ''} />
      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-md bg-destructive/10 px-1.5 py-1 min-w-0">
          <div className="text-2xs font-medium text-destructive mb-0.5">Remove</div>
          <OutputBlock tone="none" maxHeight="xs">
            {truncateContent(parsed.old_string ?? '', TOOL_INPUT_DIFF_TRUNCATE)}
          </OutputBlock>
        </div>
        <div className="rounded-md bg-success/10 px-1.5 py-1 min-w-0">
          <div className="text-2xs font-medium text-success mb-0.5">Add</div>
          <OutputBlock tone="none" maxHeight="xs">
            {truncateContent(parsed.new_string ?? '', TOOL_INPUT_DIFF_TRUNCATE)}
          </OutputBlock>
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// Tool Input Renderer
// =============================================================================

export interface ToolInputRendererProps {
  name: string;
  input: Record<string, unknown>;
  resultContent?: ToolResultContentValue;
}

function renderSpecialToolInput({
  name,
  input,
  resultContent,
}: ToolInputRendererProps): ReactElement | null {
  if (name === 'Task') {
    return <TaskToolRenderer input={input} />;
  }

  if (name === 'TodoWrite') {
    return <TodoWriteToolRenderer input={input} />;
  }

  if (isRunLikeToolName(name)) {
    return <RunToolRenderer input={input} />;
  }

  if (isWebSearchToolName(name)) {
    return <WebSearchToolRenderer input={input} resultContent={resultContent} />;
  }

  const fileChangePayload = parseCodexFileChangeToolInput(input);
  if (fileChangePayload && isCodexFileChangeToolName(name)) {
    return (
      <CodexFileChangeRenderer
        payload={fileChangePayload}
        rawPayload={serializeUnknownPayload(input)}
      />
    );
  }

  return null;
}

export const ToolInputRenderer = memo(function ToolInputRenderer({
  name,
  input,
  resultContent,
}: ToolInputRendererProps) {
  const specialRenderer = renderSpecialToolInput({ name, input, resultContent });
  if (specialRenderer) {
    return specialRenderer;
  }

  // Special rendering for common tools
  switch (name) {
    case 'Read':
      return <ReadToolRenderer input={input} />;

    case 'Write':
      return <WriteToolRenderer input={input} />;

    case 'Edit':
      return <EditToolRenderer input={input} />;

    case 'Bash':
      return (
        <div className="space-y-0.5 w-0 min-w-full">
          <OutputBlock wrap>{String(input.command ?? '')}</OutputBlock>
          {input.description != null && (
            <div className="text-2xs text-muted-foreground">{String(input.description)}</div>
          )}
        </div>
      );

    case 'Glob':
    case 'Grep':
      return (
        <div className="space-y-0.5 w-0 min-w-full">
          <div className="font-mono text-xs">{String(input.pattern ?? '')}</div>
          {input.path != null && <FilePathDisplay path={String(input.path)} />}
        </div>
      );

    default:
      return <RawToolInput input={input} />;
  }
});
