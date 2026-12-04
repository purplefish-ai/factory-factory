import { PencilIcon } from '@phosphor-icons/react/dist/csr/Pencil';
import { PlayIcon } from '@phosphor-icons/react/dist/csr/Play';
import { SquareIcon } from '@phosphor-icons/react/dist/csr/Square';
import { IconButton } from '@/client/components/icon-button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { DevServerSetupPanel } from './dev-server-setup-panel';
import { useRunScriptControls } from './use-run-script-controls';

interface RunScriptButtonProps {
  workspaceId: string;
}

export function RunScriptButton({ workspaceId }: RunScriptButtonProps) {
  const { status, toggle, starting, stopping, openSetupPanel, setupPanel } =
    useRunScriptControls(workspaceId);

  // Show setup button if no run script configured
  if (!status?.hasRunScript) {
    return (
      <>
        <DevServerSetupPanel {...setupPanel} />
        <IconButton label="Setup dev server" size="icon-sm" onClick={openSetupPanel}>
          <PlayIcon className="text-success" weight="fill" />
        </IconButton>
      </>
    );
  }

  const isRunning = status.status === 'RUNNING';
  const isLoading = starting || stopping;

  const tooltipText = (() => {
    if (isLoading) {
      return starting ? 'Starting dev server…' : 'Stopping dev server…';
    }
    if (isRunning) {
      return status.port ? `Stop dev server (port ${status.port})` : 'Stop dev server';
    }
    return status.runScriptCommand
      ? `Start dev server: ${status.runScriptCommand}`
      : 'Start dev server';
  })();

  return (
    <>
      <DevServerSetupPanel
        {...setupPanel}
        currentConfig={{
          run: status.runScriptCommand,
          postRun: status.runScriptPostRunCommand,
          cleanup: status.runScriptCleanupCommand,
        }}
      />
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span>
            <IconButton label={tooltipText} size="icon-sm" onClick={toggle} pending={isLoading}>
              {isRunning ? (
                <SquareIcon className="text-destructive" weight="fill" />
              ) : (
                <PlayIcon className="text-success" weight="fill" />
              )}
            </IconButton>
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem onClick={openSetupPanel}>
            <PencilIcon className="mr-2 h-4 w-4" />
            Edit dev server configuration
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </>
  );
}
