import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import { getAgentCreateLabel } from '@/client/features/agents';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

type LaunchMode = 'STANDARD' | 'PERIODIC_TASK';
export function WorkspaceLaunchButton({
  mode,
  runOnCreate,
  purpose,
  isCreating,
  isBusy,
  disabled,
  reason,
  onLaunch,
  onModeChange,
}: {
  mode: LaunchMode;
  runOnCreate: boolean;
  purpose?: 'event-agent';
  isCreating: boolean;
  isBusy: boolean;
  disabled: boolean;
  reason?: string;
  onLaunch: () => void;
  onModeChange: (mode: LaunchMode) => void;
}) {
  return (
    <div className="flex min-w-0">
      <Button
        size="compact"
        className={cn(
          'min-w-0 shrink whitespace-nowrap',
          !purpose && 'rounded-r-none',
          mode !== 'STANDARD' && 'bg-primary/90'
        )}
        onClick={onLaunch}
        pending={isCreating}
        disabled={disabled}
        title={reason}
        aria-description={reason}
      >
        <span className="truncate">
          {mode === 'PERIODIC_TASK' ? getAgentCreateLabel(runOnCreate) : 'Launch'}
        </span>
      </Button>
      {!purpose && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon-compact"
              className="rounded-l-none border-l border-primary-foreground/20"
              disabled={isBusy}
              aria-label="Choose launch mode"
            >
              <CaretDownIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="text-xs">
            <DropdownMenuItem className="text-xs" onClick={() => onModeChange('STANDARD')}>
              Launch as Standard Workspace
            </DropdownMenuItem>
            <DropdownMenuItem className="text-xs" onClick={() => onModeChange('PERIODIC_TASK')}>
              <RobotIcon className="mr-1.5 size-3" />
              Create automation
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
