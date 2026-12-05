import { ArrowsLeftRightIcon } from '@phosphor-icons/react/dist/csr/ArrowsLeftRight';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { FileDashedIcon } from '@phosphor-icons/react/dist/csr/FileDashed';
import { FileMinusIcon } from '@phosphor-icons/react/dist/csr/FileMinus';
import { FilePlusIcon } from '@phosphor-icons/react/dist/csr/FilePlus';
import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { memo } from 'react';
import { Disclosure } from '@/client/components/disclosure';
import { OutputBlock } from '@/client/components/output-block';
import { StatusChip, StatusIcon } from '@/client/components/status-indicators';
import { withOccurrenceKeys } from '@/client/lib/list-keys';
import type { StatusTone } from '@/client/lib/status-tones';
import type {
  CodexFileChangeEntry,
  CodexFileChangeKind,
  CodexFileChangePayload,
} from './file-change-parser';

const MAX_VISIBLE_CHANGES = 8;
const DIFF_PREVIEW_TRUNCATE = 4000;
const RAW_PAYLOAD_TRUNCATE = 12_000;

function truncateContent(content: string, maxLength: number): string {
  if (content.length <= maxLength) {
    return content;
  }
  return `${content.slice(0, maxLength)}\n… (truncated)`;
}

function getKindLabel(kind: CodexFileChangeKind): string {
  switch (kind) {
    case 'create':
      return 'Added';
    case 'update':
      return 'Modified';
    case 'delete':
      return 'Deleted';
    case 'move':
      return 'Moved';
    case 'unknown':
      return 'Changed';
  }
}

function getKindMeta(kind: CodexFileChangeKind): { icon: Icon; tone: StatusTone } {
  switch (kind) {
    case 'create':
      return { icon: FilePlusIcon, tone: 'success' };
    case 'update':
      return { icon: FileCodeIcon, tone: 'warning' };
    case 'delete':
      return { icon: FileMinusIcon, tone: 'danger' };
    case 'move':
      return { icon: ArrowsLeftRightIcon, tone: 'info' };
    case 'unknown':
      return { icon: FileDashedIcon, tone: 'neutral' };
  }
}

function splitPath(path: string): { directory: string; filename: string } {
  const parts = path.split('/');
  const filename = parts[parts.length - 1] ?? path;
  return {
    filename,
    directory: parts.slice(0, -1).join('/'),
  };
}

function buildKindCounts(
  changes: CodexFileChangeEntry[]
): Array<{ kind: CodexFileChangeKind; count: number }> {
  const counts = new Map<CodexFileChangeKind, number>();
  for (const change of changes) {
    counts.set(change.kind, (counts.get(change.kind) ?? 0) + 1);
  }

  const orderedKinds: CodexFileChangeKind[] = ['create', 'update', 'delete', 'move', 'unknown'];
  return orderedKinds
    .map((kind) => ({ kind, count: counts.get(kind) ?? 0 }))
    .filter((entry) => entry.count > 0);
}

export interface CodexFileChangeRendererProps {
  payload: CodexFileChangePayload;
  rawPayload?: string;
}

export const CodexFileChangeRenderer = memo(function CodexFileChangeRenderer({
  payload,
  rawPayload,
}: CodexFileChangeRendererProps) {
  const visibleChanges = payload.changes.slice(0, MAX_VISIBLE_CHANGES);
  const remainingCount = Math.max(0, payload.changes.length - visibleChanges.length);
  const kindCounts = buildKindCounts(payload.changes);
  const raw = rawPayload ?? payload.rawText;

  return (
    <div className="space-y-2 w-0 min-w-full">
      <div className="space-y-1">
        <div className="flex items-center gap-1.5 text-xs">
          <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">
            {payload.changes.length} file {payload.changes.length === 1 ? 'change' : 'changes'}
          </span>
          {payload.status && (
            <StatusChip tone="neutral" className="ml-auto">
              {payload.status}
            </StatusChip>
          )}
        </div>
        {kindCounts.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {kindCounts.map(({ kind, count }) => (
              <StatusChip key={`${kind}-${count}`} tone={getKindMeta(kind).tone}>
                {count} {getKindLabel(kind)}
              </StatusChip>
            ))}
          </div>
        )}
      </div>

      {visibleChanges.length === 0 ? (
        <div className="rounded-md border bg-muted/20 px-2 py-1.5 text-xs text-muted-foreground">
          No file paths were included in this payload.
        </div>
      ) : (
        <div className="space-y-1.5">
          {withOccurrenceKeys(visibleChanges, (change) =>
            JSON.stringify([change.path, change.kind, change.movePath])
          ).map(({ item: change, key }) => {
            const meta = getKindMeta(change.kind);
            const { directory, filename } = splitPath(change.path);

            return (
              <div key={key} className="rounded-md border bg-muted/20 px-2 py-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <StatusIcon tone={meta.tone} icon={meta.icon} className="size-4" />
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-xs truncate" title={change.path}>
                      {filename}
                    </div>
                    {directory && (
                      <div className="text-2xs text-muted-foreground truncate" title={directory}>
                        {directory}
                      </div>
                    )}
                  </div>
                  <StatusChip tone={meta.tone}>{getKindLabel(change.kind)}</StatusChip>
                </div>
                {change.movePath && (
                  <div className="mt-1 flex items-center gap-1 text-2xs text-muted-foreground">
                    <ArrowsLeftRightIcon className="size-3 shrink-0" />
                    <span className="font-mono truncate" title={change.movePath}>
                      {change.movePath}
                    </span>
                  </div>
                )}
                {change.diff && (
                  <Disclosure summary="Diff preview" className="mt-1 text-xs">
                    <OutputBlock maxHeight="md">
                      {truncateContent(change.diff, DIFF_PREVIEW_TRUNCATE)}
                    </OutputBlock>
                  </Disclosure>
                )}
              </div>
            );
          })}

          {remainingCount > 0 && (
            <div className="text-2xs text-muted-foreground">
              +{remainingCount} more file {remainingCount === 1 ? 'change' : 'changes'}
            </div>
          )}
        </div>
      )}

      {raw && (
        <Disclosure summary="Raw payload" className="text-xs">
          <OutputBlock maxHeight="md">{truncateContent(raw, RAW_PAYLOAD_TRUNCATE)}</OutputBlock>
        </Disclosure>
      )}
    </div>
  );
});
