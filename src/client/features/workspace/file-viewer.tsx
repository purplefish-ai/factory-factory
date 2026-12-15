import { DownloadIcon } from '@phosphor-icons/react/dist/csr/Download';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { FileIcon } from '@phosphor-icons/react/dist/csr/File';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import type { inferRouterOutputs } from '@trpc/server';
import type { RefObject, UIEvent } from 'react';
import { useRef, useState } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { PanelHeader } from '@/client/components/panel-header';
import { QueryState } from '@/client/components/query-state';
import { StatusCallout } from '@/client/components/status-callout';
import { useTheme } from '@/client/components/theme-provider';
import { STALE_TIME_MS } from '@/client/data/query-options';
import type { AppRouter } from '@/client/data/trpc';
import { trpc } from '@/client/data/trpc';
import { ErrorBoundary } from '@/client/error-boundary';
import { MarkdownRenderer } from '@/client/features/markdown';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { formatBytes } from '@/lib/formatters';
import { workspaceFileDownloadUrl } from '@/shared/workspace-file-download';
import { FileCode } from './file-code';
import { ImageFilePreview } from './image-file-preview';
import { usePersistentScroll } from './use-persistent-scroll';

// =============================================================================
// Types
// =============================================================================

interface FileViewerProps {
  workspaceId: string;
  filePath: string;
  tabId: string;
}

type RouterOutputs = inferRouterOutputs<AppRouter>;
type FileData = RouterOutputs['workspace']['readFile'];

// =============================================================================
// Main Component
// =============================================================================

export function FileViewer({ workspaceId, filePath, tabId }: FileViewerProps) {
  const { resolvedTheme } = useTheme();
  const isTemporaryFile = filePath.startsWith('/');
  const query = trpc.workspace.readFile.useQuery(
    { workspaceId, path: filePath },
    isTemporaryFile ? { staleTime: STALE_TIME_MS.none } : undefined
  );
  const syntaxTheme = resolvedTheme === 'dark' ? 'dark' : 'light';

  // A refresh notice sits above the loaded file, so the file fills the rest of the column.
  return (
    <div className="flex h-full flex-col">
      <QueryState
        query={query}
        errorTitle="Couldn't load file"
        // A file too large to preview, such as an image over 20 MB, can still download.
        errorAction={
          <DownloadFileButton
            downloadUrl={workspaceFileDownloadUrl(workspaceId, filePath)}
            filePath={filePath}
            variant="outline"
            size="sm"
          />
        }
        loadingMessage="Loading file…"
        className="h-full"
        notFound={
          isTemporaryFile ? (
            <EmptyState icon={FileCodeIcon} title="File no longer exists" className="h-full" />
          ) : undefined
        }
      >
        {(data) => (
          <FileViewerLoaded
            workspaceId={workspaceId}
            filePath={filePath}
            tabId={tabId}
            data={data}
            syntaxTheme={syntaxTheme}
          />
        )}
      </QueryState>
    </div>
  );
}

interface FileViewerLoadedProps {
  workspaceId: string;
  filePath: string;
  tabId: string;
  data: FileData;
  syntaxTheme: 'dark' | 'light';
}

/** A same-origin link, so the browser saves the full file with its own progress UI. */
function DownloadFileButton({
  downloadUrl,
  filePath,
  variant,
  size,
}: {
  downloadUrl: string;
  filePath: string;
  variant: 'ghost' | 'outline';
  size: 'compact' | 'sm';
}) {
  const fileName = filePath.split('/').pop() ?? filePath;
  return (
    <Button variant={variant} size={size} asChild>
      <a href={downloadUrl} download={fileName}>
        <DownloadIcon />
        Download
      </a>
    </Button>
  );
}

function FileViewerHeader({
  filePath,
  downloadUrl,
  isMarkdown,
  showPreview,
  onTogglePreview,
  fileSizeLabel,
  language,
}: {
  filePath: string;
  downloadUrl: string;
  isMarkdown: boolean;
  showPreview: boolean;
  onTogglePreview: () => void;
  fileSizeLabel: string;
  language: string;
}) {
  return (
    <PanelHeader
      variant="file"
      icon={<FileCodeIcon />}
      title={filePath}
      actions={
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {isMarkdown && (
            <Button variant="ghost" size="compact" onClick={onTogglePreview}>
              {showPreview ? <FileCodeIcon /> : <EyeIcon />}
              {showPreview ? 'Code' : 'Preview'}
            </Button>
          )}
          <DownloadFileButton
            downloadUrl={downloadUrl}
            filePath={filePath}
            variant="ghost"
            size="compact"
          />
          <span>{fileSizeLabel}</span>
          <span className="uppercase">{language}</span>
        </div>
      }
    />
  );
}

function TruncatedWarning({ fileSizeLabel }: { fileSizeLabel: string }) {
  return (
    <StatusCallout tone="warning" variant="strip" className="px-4">
      File truncated to 1MB. Actual size: {fileSizeLabel}. Download it to get the whole file.
    </StatusCallout>
  );
}

function FileViewerContent({
  data,
  filePath,
  downloadUrl,
  fileSizeLabel,
  isMarkdown,
  showPreview,
  syntaxTheme,
  onScroll,
  viewportRef,
}: {
  data: FileData;
  filePath: string;
  downloadUrl: string;
  fileSizeLabel: string;
  isMarkdown: boolean;
  showPreview: boolean;
  syntaxTheme: 'dark' | 'light';
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  viewportRef: RefObject<HTMLDivElement | null>;
}) {
  if (data.image) {
    return (
      <ImageFilePreview
        key={data.image.data}
        src={`data:${data.image.mimeType};base64,${data.image.data}`}
        filePath={filePath}
      />
    );
  }

  if (data.isBinary) {
    return (
      <EmptyState
        icon={FileIcon}
        title="Can't preview this file"
        description={`It's a binary file (${fileSizeLabel}). Download it to open it in another app.`}
        action={
          <DownloadFileButton
            downloadUrl={downloadUrl}
            filePath={filePath}
            variant="outline"
            size="sm"
          />
        }
        className="flex-1"
      />
    );
  }

  if (isMarkdown && showPreview) {
    return (
      <ScrollArea className="flex-1" onScroll={onScroll} viewportRef={viewportRef}>
        <div className="p-4">
          <ErrorBoundary
            variant="compact"
            title="Couldn't render the preview"
            resetKey={data.content}
          >
            <MarkdownRenderer content={data.content} />
          </ErrorBoundary>
        </div>
      </ScrollArea>
    );
  }

  return (
    <ScrollArea className="flex-1" onScroll={onScroll} viewportRef={viewportRef} scrollbars="both">
      <FileCode content={data.content} language={data.language} theme={syntaxTheme} />
    </ScrollArea>
  );
}

function FileViewerLoaded({
  workspaceId,
  filePath,
  tabId,
  data,
  syntaxTheme,
}: FileViewerLoadedProps) {
  const isMarkdown =
    filePath.endsWith('.md') || filePath.endsWith('.markdown') || data.language === 'markdown';

  const [showPreview, setShowPreview] = useState(isMarkdown && !data.isBinary);
  const codeViewportRef = useRef<HTMLDivElement>(null);
  const markdownViewportRef = useRef<HTMLDivElement>(null);

  const { handleScroll: handleCodeScroll } = usePersistentScroll({
    tabId,
    mode: 'code',
    viewportRef: codeViewportRef,
    enabled: !showPreview,
    restoreDeps: [showPreview, filePath, data.content.length, data.size, data.isBinary],
  });

  const { handleScroll: handleMarkdownScroll } = usePersistentScroll({
    tabId,
    mode: 'markdown',
    viewportRef: markdownViewportRef,
    enabled: showPreview && isMarkdown,
    restoreDeps: [showPreview, filePath, data.content.length, data.size, data.isBinary],
  });

  const fileSizeLabel = formatBytes(data.size, { precision: 1 });
  const onTogglePreview = () => setShowPreview((prev) => !prev);
  const downloadUrl = workspaceFileDownloadUrl(workspaceId, filePath);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <FileViewerHeader
        filePath={filePath}
        downloadUrl={downloadUrl}
        isMarkdown={isMarkdown && !data.isBinary}
        showPreview={showPreview}
        onTogglePreview={onTogglePreview}
        fileSizeLabel={fileSizeLabel}
        language={data.language}
      />

      {data.truncated && <TruncatedWarning fileSizeLabel={fileSizeLabel} />}

      <FileViewerContent
        data={data}
        filePath={filePath}
        downloadUrl={downloadUrl}
        fileSizeLabel={fileSizeLabel}
        isMarkdown={isMarkdown}
        showPreview={showPreview}
        syntaxTheme={syntaxTheme}
        onScroll={showPreview ? handleMarkdownScroll : handleCodeScroll}
        viewportRef={showPreview ? markdownViewportRef : codeViewportRef}
      />
    </div>
  );
}
