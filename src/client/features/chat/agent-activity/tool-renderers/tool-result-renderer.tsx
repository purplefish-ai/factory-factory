import { memo } from 'react';
import { ChatImage, imageDataUrl } from '@/client/components/chat-image';
import { Disclosure } from '@/client/components/disclosure';
import { OutputBlock } from '@/client/components/output-block';
import { SectionLabel } from '@/client/components/section-label';
import { MarkdownRenderer } from '@/client/features/markdown';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import type { ImageItem, TextItem, ToolResultContentValue } from '@/lib/chat-protocol';
import { chatImageUrl } from '@/shared/chat-image-ref';
import {
  type CodexFileChangePayload,
  isCodexFileChangeToolName,
  parseCodexFileChangeToolResult,
} from './file-change-parser';
import { CodexFileChangeRenderer } from './file-change-renderer';
import { extractPlanToolResult } from './tool-result-plan';

// =============================================================================
// Constants
// =============================================================================

const TOOL_RESULT_CONTENT_TRUNCATE = 20_000;
const TOOL_RESULT_ITEM_TEXT_TRUNCATE = 20_000;

function hasStandaloneFileChangeSignature(payload: CodexFileChangePayload): boolean {
  const hasCallId = payload.id?.startsWith('call_') ?? false;
  const hasStatus = typeof payload.status === 'string' && payload.status.length > 0;
  return payload.changes.length > 0 && (hasCallId || hasStatus);
}

function truncateContent(content: string, maxLength: number): string {
  if (content.length <= maxLength) {
    return content;
  }
  return `${content.slice(0, maxLength)}\n… (truncated)`;
}

// =============================================================================
// Tool Result Content Renderer
// =============================================================================

export interface ToolResultContentRendererProps {
  content: ToolResultContentValue;
  isError: boolean;
  toolName?: string;
}

type ResultGroup = { type: 'image'; item: ImageItem } | { type: 'text'; items: TextItem[] };

function groupResultContent(content: Array<ImageItem | TextItem>): ResultGroup[] {
  const groups: ResultGroup[] = [];
  for (const item of content) {
    if (item.type === 'image') {
      groups.push({ type: 'image', item });
      continue;
    }
    const previous = groups.at(-1);
    if (previous?.type === 'text') {
      previous.items.push(item);
    } else {
      groups.push({ type: 'text', items: [item] });
    }
  }
  return groups;
}

function imageGroupKey({ source }: ImageItem): string {
  return source.type === 'ref'
    ? source.id
    : `${source.media_type}:${source.data.length}:${source.data.slice(0, 64)}:${source.data.slice(-64)}`;
}

/** Inline bytes as a data URL; a server reference from its cached, immutable URL. */
function ToolResultImage({ item: { source } }: { item: ImageItem }) {
  if (source.type === 'ref') {
    const url = chatImageUrl(source.id);
    return (
      <ChatImage
        src={url}
        alt="tool result image"
        source={url}
        width={source.width}
        height={source.height}
        retryable
      />
    );
  }
  return (
    <ChatImage
      src={imageDataUrl(source.media_type, source.data) ?? undefined}
      alt="tool result image"
      source={`data:${source.media_type};base64,${source.data}`}
    />
  );
}

export const ToolResultContentRenderer = memo(function ToolResultContentRenderer({
  content,
  isError,
  toolName,
}: ToolResultContentRendererProps) {
  if (Array.isArray(content)) {
    if (content.some((item) => item.type === 'image')) {
      return (
        <div className="space-y-1 w-0 min-w-full">
          {withOccurrenceKeys(groupResultContent(content), (group) =>
            group.type === 'text'
              ? (group.items[0]?.text.slice(0, 64) ?? '')
              : imageGroupKey(group.item)
          ).map(({ item: group, key }) =>
            group.type === 'text' ? (
              <ToolResultContentRenderer
                key={key}
                content={group.items}
                isError={isError}
                toolName={toolName}
              />
            ) : (
              <ToolResultImage key={key} item={group.item} />
            )
          )}
        </div>
      );
    }
  }
  const fileChangeResult = isError ? null : parseCodexFileChangeToolResult(content);
  const shouldRenderFileChange =
    fileChangeResult !== null &&
    ((toolName !== undefined && isCodexFileChangeToolName(toolName)) ||
      (toolName === undefined && hasStandaloneFileChangeSignature(fileChangeResult)));

  if (shouldRenderFileChange) {
    return <CodexFileChangeRenderer payload={fileChangeResult} />;
  }

  const planResult = isError ? null : extractPlanToolResult(content);
  if (planResult) {
    const rendered = truncateContent(planResult.planText, TOOL_RESULT_CONTENT_TRUNCATE);
    const raw = truncateContent(planResult.rawText, TOOL_RESULT_CONTENT_TRUNCATE);
    return (
      <div className="space-y-1 w-0 min-w-full">
        <div className="rounded-md border bg-muted/20">
          <SectionLabel asChild>
            <div className="px-2 py-1">Plan</div>
          </SectionLabel>
          <div className="border-t px-2 py-2 max-h-64 overflow-y-auto text-sm leading-relaxed">
            <MarkdownRenderer content={rendered} />
          </div>
        </div>
        <Disclosure summary="Raw payload" className="text-xs">
          <OutputBlock maxHeight="md">{raw}</OutputBlock>
        </Disclosure>
      </div>
    );
  }

  if (typeof content === 'string') {
    return (
      <div className="w-0 min-w-full">
        <OutputBlock maxHeight="md" tone={isError ? 'danger' : 'muted'}>
          {truncateContent(content, TOOL_RESULT_CONTENT_TRUNCATE)}
        </OutputBlock>
      </div>
    );
  }

  // Handle array of text/image items
  return (
    <div className="space-y-1 w-0 min-w-full">
      {content.map((item, index) => {
        const key =
          item.type === 'text' ? `text-${index}-${(item.text ?? '').slice(0, 20)}` : `img-${index}`;
        if (item.type === 'text') {
          return (
            <OutputBlock key={key} maxHeight="md" tone={isError ? 'danger' : 'muted'}>
              {truncateContent(item.text ?? '', TOOL_RESULT_ITEM_TEXT_TRUNCATE)}
            </OutputBlock>
          );
        }
        return null;
      })}
    </div>
  );
});
