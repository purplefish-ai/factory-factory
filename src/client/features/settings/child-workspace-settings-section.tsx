import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingRow, SettingsSection } from '@/client/components/settings-section';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { Switch } from '@/components/ui/switch';

interface ChildWorkspaceSettingsViewProps {
  query: QueryStateQuery<Pick<UserSettings, 'childWorkspacesEnabled'>>;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  onUpdate: (patch: UserSettingsPatch) => void;
}

export function ChildWorkspaceSettingsView({
  query,
  isSaving,
  onUpdate,
}: ChildWorkspaceSettingsViewProps) {
  return (
    <SettingsSection
      title="Child workspaces"
      description="Delegate work to separate child workspaces"
      query={query}
      errorTitle="Couldn't load child workspace settings"
    >
      {(settings) => (
        <SettingRow
          label="Enable child workspaces"
          htmlFor="child-workspaces-toggle"
          description="Show child workspace controls and let agents delegate work. Existing workspaces are preserved when disabled."
          saving={isSaving('childWorkspacesEnabled')}
        >
          <Switch
            id="child-workspaces-toggle"
            checked={settings.childWorkspacesEnabled}
            onCheckedChange={(checked) => onUpdate({ childWorkspacesEnabled: checked })}
          />
        </SettingRow>
      )}
    </SettingsSection>
  );
}

export function ChildWorkspaceSettingsSection() {
  const settingsQuery = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  return (
    <ChildWorkspaceSettingsView
      query={settingsQuery}
      isSaving={updateSettings.isSaving}
      onUpdate={(patch) => updateSettings.mutate(patch)}
    />
  );
}
