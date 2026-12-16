import { PaperclipIcon } from '@phosphor-icons/react/dist/csr/Paperclip';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/csr/WarningCircle';
import type { ReactNode } from 'react';
import { getConfigPresentation } from '@/client/components/acp-config-presentation';
import { IconButton } from '@/client/components/icon-button';
import { PasteImageButton } from '@/client/features/composer';
import {
  AccessModeSelector,
  LaunchAccountPicker,
  PlanningSelector,
  SessionLaunchControls,
  type SessionLaunchControlsProps,
} from '@/client/features/session-selection';
import { RatchetToggleButton } from '@/client/features/workspace';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/** Keep model settings and workspace actions in stable groups at sidebar widths. */
export function WorkspaceCreationOptions({
  selection,
  enabled,
  disabled,
  settingsLoading,
  ratchetEnabled,
  onRatchetChange,
  onAttach,
  onPasteImage,
  children,
}: {
  selection: SessionLaunchControlsProps;
  enabled: boolean;
  disabled: boolean;
  settingsLoading: boolean;
  ratchetEnabled: boolean;
  onRatchetChange: (value: boolean) => void;
  onAttach: () => void;
  onPasteImage?: () => Promise<void>;
  children: ReactNode;
}) {
  const disabledReason = disabled ? 'Creating workspace' : undefined;
  return (
    <div className="space-y-1">
      {enabled && (
        <SessionLaunchControls
          {...selection}
          account={undefined}
          accessMode={undefined}
          planMode={undefined}
          className="flex-nowrap"
          disabled={disabled}
          disabledReason={disabledReason}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {enabled && (
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              type="button"
              label="Attach files"
              size="icon-compact"
              className="shrink-0"
              onClick={onAttach}
              disabled={disabled}
            >
              <PaperclipIcon />
            </IconButton>
            {onPasteImage && <PasteImageButton onPaste={onPasteImage} disabled={disabled} />}
            <WorkspaceSettings
              selection={selection}
              disabled={disabled}
              settingsLoading={settingsLoading}
              ratchetEnabled={ratchetEnabled}
              onRatchetChange={onRatchetChange}
            />
          </div>
        )}
        <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
          {children}
        </div>
      </div>
    </div>
  );
}

function WorkspaceSettings({
  selection,
  disabled,
  settingsLoading,
  ratchetEnabled,
  onRatchetChange,
}: {
  selection: SessionLaunchControlsProps;
  disabled: boolean;
  settingsLoading: boolean;
  ratchetEnabled: boolean;
  onRatchetChange: (value: boolean) => void;
}) {
  const { account, accessMode, planMode } = selection;
  const disabledReason = disabled ? 'Creating workspace' : undefined;
  const { invalid, active, warning, description } = getSettingsStatus(selection, ratchetEnabled);
  const SettingsIcon = invalid || warning ? WarningCircleIcon : SlidersHorizontalIcon;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          label="Workspace settings"
          tooltip={description || 'Workspace settings'}
          size="icon-compact"
          className={cn(
            'relative shrink-0 text-muted-foreground',
            active && 'text-foreground',
            warning && 'text-warning',
            invalid && 'text-destructive'
          )}
          aria-description={description}
          aria-invalid={invalid || undefined}
          disabled={disabled}
        >
          <SettingsIcon aria-hidden="true" />
          {active && !invalid && (
            <span className="absolute right-1 top-1 size-1 rounded-full bg-primary" />
          )}
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        className="w-64 space-y-3 p-3"
        aria-label="Workspace settings"
        onKeyDown={(event) => event.stopPropagation()}
      >
        <p className="text-xs font-medium">Workspace settings</p>
        {selection.provider && account && (
          <SettingRow label="Account">
            <LaunchAccountPicker {...account} provider={selection.provider} disabled={disabled} />
          </SettingRow>
        )}
        {accessMode && (
          <SettingRow label="Access">
            <AccessModeSelector control={accessMode} disabled={disabled} compact={false} />
          </SettingRow>
        )}
        {planMode && (
          <SettingRow label="Plan mode">
            <PlanningSelector
              control={planMode}
              disabled={disabled}
              disabledReason={disabledReason}
              showLabel
            />
          </SettingRow>
        )}
        <SettingRow label="PR updates">
          <RatchetToggleButton
            enabled={ratchetEnabled}
            state="IDLE"
            label={ratchetEnabled ? 'On' : 'Off'}
            onToggle={onRatchetChange}
            disabled={settingsLoading || disabled}
          />
        </SettingRow>
      </PopoverContent>
    </Popover>
  );
}

function getSettingsStatus(selection: SessionLaunchControlsProps, ratchetEnabled: boolean) {
  const { account, accessMode, planMode } = selection;
  const invalid = Boolean(
    accessMode?.invalid || (planMode?.enabled && !planMode.loading && !planMode.supported)
  );
  const active = Boolean(account?.value || planMode?.enabled || ratchetEnabled);
  const { warning, accessDescription } = getAccessStatus(accessMode);
  const summary = [
    accessDescription,
    planMode?.enabled && 'Plan on',
    ratchetEnabled && 'PR updates on',
    account?.value && account.accounts.find((entry) => entry.id === account.value)?.label,
  ]
    .filter(Boolean)
    .join(' · ');
  const description = invalid
    ? (selection.unavailableReason ?? 'Review workspace settings before launching')
    : summary;
  return { invalid, active, warning, description };
}

function getAccessStatus(control: SessionLaunchControlsProps['accessMode']) {
  const { warning } = getConfigPresentation({
    id: 'mode',
    name: 'Access',
    type: 'select',
    currentValue: control?.value ?? '',
    options: [],
  });
  const label = control?.options.find((option) => option.value === control.value)?.label;
  return {
    warning,
    accessDescription: warning ? `Warning: ${label ?? 'Unrestricted access'}` : label,
  };
}

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}
