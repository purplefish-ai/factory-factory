import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { FileCodeIcon } from '@phosphor-icons/react/dist/csr/FileCode';
import { PencilIcon } from '@phosphor-icons/react/dist/csr/Pencil';
import { useState } from 'react';
import { toast } from 'sonner';
import { FactoryConfigScripts } from '@/client/components/factory-config-scripts';
import { QueryErrorState } from '@/client/components/query-error-state';
import { QueryState, type QueryStateQuery } from '@/client/components/query-state';
import { SettingsSection } from '@/client/components/settings-section';
import { StatusChip } from '@/client/components/status-indicators';
import { DevServerSetupPanel } from '@/client/features/workspace';
import { runInBackground } from '@/client/lib/background-task';
import { trpc } from '@/client/lib/trpc';
import { Button } from '@/components/ui/button';
import type { FactoryConfig } from '@/shared/schemas/factory-config.schema';

interface ProjectFactoryConfigViewProps {
  projectName: string;
  /** The repository's factory-factory.json; `null` data when it has none. */
  query: QueryStateQuery<FactoryConfig | null> & { isSuccess: boolean };
  /** Whether the script editor is open; it only opens over a current read. */
  editorOpen: boolean;
  onEditorOpenChange: (open: boolean) => void;
  onSave: (config: FactoryConfig) => void;
  isSaving: boolean;
  saveError: { message: string } | null;
  onRefreshWorkspaces: () => void;
  isRefreshing: boolean;
}

export function ProjectFactoryConfigView({
  projectName,
  query,
  editorOpen,
  onEditorOpenChange,
  onSave,
  isSaving,
  saveError,
  onRefreshWorkspaces,
  isRefreshing,
}: ProjectFactoryConfigViewProps) {
  const { data: factoryConfig, isSuccess } = query;
  return (
    <>
      {isSuccess && (
        <DevServerSetupPanel
          open={editorOpen}
          onOpenChange={onEditorOpenChange}
          currentConfig={factoryConfig ? factoryConfig.scripts : undefined}
          onSave={onSave}
          isPending={isSaving}
          error={saveError}
        />
      )}
      <SettingsSection
        title="Factory configuration"
        headingLevel={4}
        icon={<FileCodeIcon className="h-5 w-5" />}
        description={
          <span className="[overflow-wrap:anywhere]">
            Workspace setup and run scripts for {projectName} (factory-factory.json)
          </span>
        }
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {isSuccess &&
              (factoryConfig ? (
                <StatusChip tone="success" icon={CheckCircleIcon} size="md">
                  Configured
                </StatusChip>
              ) : (
                <StatusChip tone="neutral" icon={FileCodeIcon} size="md">
                  Not configured
                </StatusChip>
              ))}
            <Button
              variant="ghost"
              size="icon-compact"
              aria-label="Edit factory configuration"
              disabled={!isSuccess}
              onClick={() => onEditorOpenChange(true)}
            >
              <PencilIcon />
            </Button>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={onRefreshWorkspaces}
            pending={isRefreshing}
            className="w-full gap-2 sm:w-auto"
          >
            <ArrowsClockwiseIcon />
            Refresh Workspaces
          </Button>
        </div>

        {query.error && query.data !== undefined ? (
          // Cached scripts stay visible, but editing waits for a fresh read.
          <QueryErrorState
            title="Couldn't refresh configuration"
            error={query.error}
            onRetry={() => void query.refetch()}
            isRetrying={query.isFetching}
          />
        ) : null}
        <QueryState
          query={query}
          errorTitle="Couldn't load configuration"
          loadingMessage="Loading configuration…"
          size="compact"
        >
          {(config) =>
            config ? (
              <FactoryConfigScripts factoryConfig={config} variant="card" />
            ) : (
              <p className="text-sm text-muted-foreground">
                No factory-factory.json found in this repository. Click the edit button above to
                configure workspace setup and run scripts.
              </p>
            )
          }
        </QueryState>
        <div className="space-y-1 border-t pt-4 text-xs text-muted-foreground">
          <p>
            <strong>Port allocation:</strong> Use{' '}
            <code className="rounded bg-muted px-1">{'{port}'}</code> in run scripts for automatic
            port allocation.
          </p>
          <p>
            <strong>Location:</strong> factory-factory.json in repository root
          </p>
        </div>
      </SettingsSection>
    </>
  );
}

export function ProjectFactoryConfigCard({
  projectId,
  projectName,
}: {
  projectId: string;
  projectName: string;
}) {
  const [editPanelOpen, setEditPanelOpen] = useState(false);
  const utils = trpc.useUtils();
  const configQuery = trpc.workspace.getFactoryConfig.useQuery({ projectId });
  const { isSuccess } = configQuery;

  // Editing waits for a fresh read: close the editor in the same render the
  // config stops being current, so a recovered read does not reopen it.
  if (editPanelOpen && !isSuccess) {
    setEditPanelOpen(false);
  }

  const saveConfig = trpc.project.saveFactoryConfig.useMutation({
    onSuccess: () => {
      runInBackground(utils.workspace.getFactoryConfig.invalidate({ projectId }));
      setEditPanelOpen(false);
    },
    onError: (error) => {
      toast.error(`Couldn't save configuration. ${error.message}`);
    },
  });

  const refreshConfigs = trpc.workspace.refreshFactoryConfigs.useMutation({
    onSuccess: (result) => {
      if (result.errors.length > 0) {
        toast.warning(
          `Refreshed ${result.updatedCount} workspace(s), but ${result.errors.length} failed`
        );
      } else {
        toast.success(`Refreshed factory-factory.json for ${result.updatedCount} workspace(s)`);
      }
    },
    onError: (error) => {
      toast.error(`Couldn't refresh configurations. ${error.message}`);
    },
  });

  return (
    <ProjectFactoryConfigView
      projectName={projectName}
      query={configQuery}
      editorOpen={editPanelOpen}
      onEditorOpenChange={setEditPanelOpen}
      onSave={(config) => {
        if (isSuccess) {
          saveConfig.mutate({ projectId, config });
        }
      }}
      isSaving={saveConfig.isPending}
      saveError={saveConfig.error}
      onRefreshWorkspaces={() => refreshConfigs.mutate({ projectId })}
      isRefreshing={refreshConfigs.isPending}
    />
  );
}
