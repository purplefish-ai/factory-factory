import type { ReactNode } from 'react';
import { ProviderCliWarning } from '@/client/components/provider-cli-warning';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingSelect, SettingsSection } from '@/client/components/settings-section';
import {
  type ProviderOptions,
  type UserSettings,
  type UserSettingsPatch,
  useProviderOptions,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { NATIVE_PERMISSION_DESCRIPTION, NATIVE_PERMISSION_OPTIONS } from './native-permission-copy';
import {
  effortOptions,
  modelOptions,
  PROVIDER_DEFAULT_EFFORT,
  PROVIDER_OPTIONS,
  toEffort,
  withSavedOption,
} from './provider-model-options';

interface ChatProviderDefaultsViewProps {
  query: QueryStateQuery<
    Pick<
      UserSettings,
      | 'defaultSessionProvider'
      | 'turnLimitMinutes'
      | 'idleSessionSuspendMinutes'
      | 'defaultClaudeModel'
      | 'defaultCodexModel'
      | 'defaultClaudeReasoningEffort'
      | 'defaultCodexReasoningEffort'
      | 'defaultWorkspacePermissions'
      | 'automationPermissions'
    >
  >;
  /** The model and effort catalog; undefined while it loads, when only saved values are listed. */
  providerOptions: ProviderOptions | undefined;
  /** Shown under the provider select, e.g. when the default provider's CLI is not signed in. */
  providerWarning: ReactNode;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  onUpdate: (patch: UserSettingsPatch) => void;
}

export function ChatProviderDefaultsView({
  query,
  providerOptions,
  providerWarning,
  isSaving,
  onUpdate,
}: ChatProviderDefaultsViewProps) {
  return (
    <SettingsSection
      title="Chat defaults"
      description="Default provider used when a workspace defers provider selection"
      query={query}
      errorTitle="Couldn't load chat defaults"
    >
      {(settings) => (
        <>
          <div className="space-y-3">
            <SettingSelect
              id="chat-default-provider"
              label="Default chat provider"
              saving={isSaving('defaultSessionProvider')}
              value={settings.defaultSessionProvider}
              options={PROVIDER_OPTIONS}
              onValueChange={(value) => onUpdate({ defaultSessionProvider: value })}
            />
            {providerWarning}
          </div>
          <SettingSelect
            id="turn-limit"
            label="Turn limit"
            description="Maximum duration of a Claude or Codex turn. Unlimited by default. Changes apply to new turns and future automation runs."
            saving={isSaving('turnLimitMinutes')}
            value={
              settings.turnLimitMinutes == null ? 'unlimited' : String(settings.turnLimitMinutes)
            }
            options={withSavedOption(
              [
                { value: 'unlimited', label: 'Unlimited' },
                ...[30, 60, 120, 240, 480, 1440].map((minutes) => ({
                  value: String(minutes),
                  label:
                    minutes < 60
                      ? `${minutes} minutes`
                      : `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`,
                })),
              ],
              settings.turnLimitMinutes == null ? 'unlimited' : String(settings.turnLimitMinutes),
              settings.turnLimitMinutes === 1 ? '1 minute' : `${settings.turnLimitMinutes} minutes`
            )}
            onValueChange={(value) =>
              onUpdate({
                turnLimitMinutes: value === 'unlimited' ? null : Number(value),
              })
            }
          />
          <SettingSelect
            id="idle-session-suspend"
            label="Suspend idle sessions"
            description="Stop an idle agent's processes to free memory; the next message restarts it with the conversation intact. Sessions running background tasks are never suspended. Merged workspaces are suspended after 10 minutes at most."
            saving={isSaving('idleSessionSuspendMinutes')}
            value={
              settings.idleSessionSuspendMinutes == null
                ? 'off'
                : String(settings.idleSessionSuspendMinutes)
            }
            options={withSavedOption(
              [
                { value: 'off', label: 'Never' },
                ...[15, 30, 60, 120].map((minutes) => ({
                  value: String(minutes),
                  label:
                    minutes < 60
                      ? `After ${minutes} minutes`
                      : `After ${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`,
                })),
              ],
              settings.idleSessionSuspendMinutes == null
                ? 'off'
                : String(settings.idleSessionSuspendMinutes),
              `After ${settings.idleSessionSuspendMinutes} minutes`
            )}
            onValueChange={(value) =>
              onUpdate({
                idleSessionSuspendMinutes: value === 'off' ? null : Number(value),
              })
            }
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <SettingSelect
              id="default-claude-model"
              label="Default Claude model"
              description={
                <>
                  Claude aliases like <code className="rounded-md bg-muted px-1">sonnet</code> and{' '}
                  <code className="rounded-md bg-muted px-1">opus</code> are supported.
                </>
              }
              saving={isSaving('defaultClaudeModel')}
              value={settings.defaultClaudeModel}
              options={modelOptions(
                providerOptions?.CLAUDE.models,
                settings.defaultClaudeModel,
                `Saved model — ${settings.defaultClaudeModel} (not in current catalog)`
              )}
              onValueChange={(value) => onUpdate({ defaultClaudeModel: value })}
            />
            <SettingSelect
              id="default-codex-model"
              label="Default Codex model"
              description="Codex options are loaded from the CLI when available."
              saving={isSaving('defaultCodexModel')}
              value={settings.defaultCodexModel}
              options={modelOptions(providerOptions?.CODEX.models, settings.defaultCodexModel)}
              onValueChange={(value) => onUpdate({ defaultCodexModel: value })}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <SettingSelect
              id="default-claude-effort"
              label="Default Claude effort"
              saving={isSaving('defaultClaudeReasoningEffort')}
              value={settings.defaultClaudeReasoningEffort ?? PROVIDER_DEFAULT_EFFORT}
              options={effortOptions(
                providerOptions?.CLAUDE.efforts,
                settings.defaultClaudeReasoningEffort
              )}
              onValueChange={(value) => onUpdate({ defaultClaudeReasoningEffort: toEffort(value) })}
            />
            <SettingSelect
              id="default-codex-effort"
              label="Default Codex effort"
              saving={isSaving('defaultCodexReasoningEffort')}
              value={settings.defaultCodexReasoningEffort ?? PROVIDER_DEFAULT_EFFORT}
              options={effortOptions(
                providerOptions?.CODEX.efforts,
                settings.defaultCodexReasoningEffort
              )}
              onValueChange={(value) => onUpdate({ defaultCodexReasoningEffort: toEffort(value) })}
            />
          </div>
          <SettingSelect
            id="workspace-permissions"
            label="Default permissions for new workspaces"
            description={NATIVE_PERMISSION_DESCRIPTION}
            saving={isSaving('defaultWorkspacePermissions')}
            value={settings.defaultWorkspacePermissions}
            options={NATIVE_PERMISSION_OPTIONS}
            onValueChange={(value) => onUpdate({ defaultWorkspacePermissions: value })}
          />
          <SettingSelect
            id="automation-permissions"
            label="Automation permissions"
            description="Scheduled and event automations use these permissions for future runs. Auto review is the default."
            saving={isSaving('automationPermissions')}
            value={settings.automationPermissions}
            options={NATIVE_PERMISSION_OPTIONS}
            onValueChange={(value) => onUpdate({ automationPermissions: value })}
          />
        </>
      )}
    </SettingsSection>
  );
}

export function ChatProviderDefaultsSection() {
  const settingsQuery = useUserSettings();
  const { data: providerOptions } = useProviderOptions();
  const updateSettings = useUpdateUserSettings();
  const provider = settingsQuery.data?.defaultSessionProvider;

  return (
    <ChatProviderDefaultsView
      query={settingsQuery}
      providerOptions={providerOptions}
      providerWarning={provider && <ProviderCliWarning provider={provider} allowManagedClaude />}
      isSaving={updateSettings.isSaving}
      onUpdate={(patch) => updateSettings.mutate(patch)}
    />
  );
}
