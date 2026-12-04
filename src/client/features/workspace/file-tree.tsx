import { FileIcon } from '@phosphor-icons/react/dist/csr/File';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { memo, useCallback } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { StatusCallout } from '@/client/components/status-callout';
import { POLL_INTERVAL_MS, STALE_TIME_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useFileTreeExpansion } from './file-tree-context';
import { FileTreeRow, fileTreeIndent } from './file-tree-row';

// =============================================================================
// Types
// =============================================================================

interface FileEntry {
  name: string;
  type: 'file' | 'directory';
  path: string;
}

interface FileTreeProps {
  workspaceId: string;
  path?: string;
  depth?: number;
  onFileSelect: (path: string, name: string) => void;
}

// =============================================================================
// Helper Functions
// =============================================================================

export function getFileIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase();
  const codeExtensions = [
    'ts',
    'tsx',
    'js',
    'jsx',
    'py',
    'rb',
    'go',
    'rs',
    'java',
    'kt',
    'swift',
    'css',
    'scss',
    'html',
    'xml',
    'json',
    'yaml',
    'yml',
    'md',
    'sql',
    'graphql',
    'sh',
    'bash',
    'zsh',
    'prisma',
  ];

  if (ext && codeExtensions.includes(ext)) {
    return <FileCodeIcon className="size-4" />;
  }
  return <FileIcon className="size-4" />;
}

export function NoWorkspaceFiles() {
  return (
    <EmptyState
      size="compact"
      icon={FolderIcon}
      title="No files available"
      description="This workspace doesn't have a directory yet."
    />
  );
}

// =============================================================================
// Sub-Components
// =============================================================================

interface DirectoryNodeProps {
  workspaceId: string;
  entry: FileEntry;
  depth: number;
  onFileSelect: (path: string, name: string) => void;
}

const DirectoryNode = memo(function DirectoryNode({
  workspaceId,
  entry,
  depth,
  onFileSelect,
}: DirectoryNodeProps) {
  const { expanded: isExpanded, toggle } = useFileTreeExpansion(entry.path);

  return (
    <div>
      <FileTreeRow
        onClick={toggle}
        depth={depth}
        expanded={isExpanded}
        icon={<FolderIcon className="size-4 text-brand" />}
        label={entry.name}
      />

      {isExpanded && (
        <FileTree
          workspaceId={workspaceId}
          path={entry.path}
          depth={depth + 1}
          onFileSelect={onFileSelect}
        />
      )}
    </div>
  );
});

interface FileNodeProps {
  entry: FileEntry;
  depth: number;
  onFileSelect: (path: string, name: string) => void;
}

const FileNode = memo(function FileNode({ entry, depth, onFileSelect }: FileNodeProps) {
  const handleClick = useCallback(() => {
    onFileSelect(entry.path, entry.name);
  }, [onFileSelect, entry.path, entry.name]);

  return (
    <FileTreeRow
      onClick={handleClick}
      depth={depth}
      icon={<span className="text-muted-foreground">{getFileIcon(entry.name)}</span>}
      label={entry.name}
    />
  );
});

// =============================================================================
// Main Component
// =============================================================================

export function FileTree({ workspaceId, path = '', depth = 0, onFileSelect }: FileTreeProps) {
  const { data, isLoading, error, refetch, isFetching } = trpc.workspace.listFiles.useQuery(
    {
      workspaceId,
      path: path || undefined,
    },
    {
      // Refetch periodically at root level only; subdirectories rarely change
      refetchInterval: depth === 0 ? POLL_INTERVAL_MS.background : false,
      // Keep data fresh to avoid refetching on navigation
      staleTime: STALE_TIME_MS.files,
    }
  );

  if (isLoading || !(data || error)) {
    return (
      <div
        className="flex items-center gap-2 px-2 py-1 text-sm text-muted-foreground"
        style={{ paddingLeft: fileTreeIndent(depth) }}
      >
        <Spinner aria-hidden="true" />
        <span>Loading…</span>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="py-1 pr-2" style={{ paddingLeft: fileTreeIndent(depth) }}>
        <StatusCallout
          role="alert"
          tone="danger"
          size="sm"
          title="Couldn't load folder"
          action={
            <Button
              variant="outline"
              size="xs"
              onClick={() => {
                void refetch();
              }}
              pending={isFetching}
              pendingLabel="Retrying…"
            >
              Retry
            </Button>
          }
        >
          {error.message}
        </StatusCallout>
      </div>
    );
  }

  const entries = data?.entries ?? [];
  const hasWorktree = data?.hasWorktree ?? false;

  if (entries.length === 0) {
    // Show different message based on whether workspace has a worktree
    if (!hasWorktree && depth === 0) {
      return <NoWorkspaceFiles />;
    }

    return (
      <div
        className="px-2 py-1 text-sm text-muted-foreground italic"
        // Past the disclosure column (size-4 plus the row gap).
        style={{ paddingLeft: fileTreeIndent(depth) + 20 }}
      >
        Empty directory
      </div>
    );
  }

  return (
    <div>
      {entries.map((entry) =>
        entry.type === 'directory' ? (
          <DirectoryNode
            key={entry.path}
            workspaceId={workspaceId}
            entry={entry}
            depth={depth}
            onFileSelect={onFileSelect}
          />
        ) : (
          <FileNode key={entry.path} entry={entry} depth={depth} onFileSelect={onFileSelect} />
        )
      )}
    </div>
  );
}
