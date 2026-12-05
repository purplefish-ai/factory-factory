import { useState } from 'react';
import { toast } from 'sonner';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingField, SettingSelect, SettingsSection } from '@/client/components/settings-section';
import { trpc } from '@/client/data/trpc';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

const IDE_OPTIONS = [
  { value: 'cursor', label: 'Cursor' },
  { value: 'vscode', label: 'VS Code' },
  { value: 'custom', label: 'Custom' },
] as const;
type IdeOption = (typeof IDE_OPTIONS)[number]['value'];

function useTestCustomCommand() {
  return trpc.userSettings.testCustomCommand.useMutation({
    onSuccess: () => {
      toast.success('Command executed');
    },
    onError: (error) => {
      toast.error(`Couldn't test the command. ${error.message}`);
    },
  });
}

interface IdeSettingsViewProps {
  query: QueryStateQuery<Pick<UserSettings, 'preferredIde' | 'customIdeCommand'>>;
  /** Custom is chosen but its command is not saved yet; the saved IDE stays in effect. */
  configuringCustomIde: boolean;
  /** Unsaved custom command text; `null` shows the saved command. */
  commandDraft: string | null;
  onCommandDraftChange: (command: string) => void;
  onIdeChange: (ide: IdeOption) => void;
  /** Saves the trimmed, nonempty command and selects Custom. */
  onSaveCommand: (command: string) => void;
  onTestCommand: (command: string) => void;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  /** True while a write from this section is pending. */
  isSubmitting: boolean;
  isTesting: boolean;
}

export function IdeSettingsView({
  query,
  configuringCustomIde,
  commandDraft,
  onCommandDraftChange,
  onIdeChange,
  onSaveCommand,
  onTestCommand,
  isSaving,
  isSubmitting,
  isTesting,
}: IdeSettingsViewProps) {
  return (
    <SettingsSection
      title="IDE settings"
      description="Configure your preferred IDE for opening workspaces"
      query={query}
      errorTitle="Couldn't load IDE settings"
    >
      {(settings) => {
        const command = commandDraft ?? settings.customIdeCommand ?? '';
        const savedIde =
          IDE_OPTIONS.find((option) => option.value === settings.preferredIde)?.value ?? 'cursor';
        const selectedIde = configuringCustomIde ? 'custom' : savedIde;
        return (
          <>
            <SettingSelect
              id="ide-select"
              label="Preferred IDE"
              saving={isSaving('preferredIde')}
              value={selectedIde}
              options={IDE_OPTIONS}
              onValueChange={onIdeChange}
            />

            {selectedIde === 'custom' && (
              <SettingField
                label="Custom command"
                htmlFor="custom-command"
                saving={isSaving('customIdeCommand')}
                description={
                  <>
                    Use <code className="bg-muted px-1 py-0.5 rounded-md">{'{workspace}'}</code> as
                    a placeholder for the workspace path. Example:{' '}
                    <code className="bg-muted px-1 py-0.5 rounded-md">
                      code-insiders {'{workspace}'}
                    </code>
                  </>
                }
              >
                <form
                  className="flex flex-col gap-2 sm:flex-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const customIdeCommand = command.trim();
                    if (customIdeCommand) {
                      onSaveCommand(customIdeCommand);
                    }
                  }}
                >
                  {/* Stays enabled while saving: disabling it would drop focus mid-edit. */}
                  <Input
                    id="custom-command"
                    value={command}
                    onChange={(e) => onCommandDraftChange(e.target.value)}
                    placeholder="code-insiders {workspace}"
                    className="font-mono text-sm flex-1"
                  />
                  <Button
                    type="submit"
                    pending={isSubmitting}
                    pendingLabel="Saving…"
                    disabled={!command.trim()}
                  >
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onTestCommand(command)}
                    pending={isTesting}
                    pendingLabel="Testing…"
                    disabled={!command.trim()}
                  >
                    Test
                  </Button>
                </form>
              </SettingField>
            )}
          </>
        );
      }}
    </SettingsSection>
  );
}

export function IdeSettingsSection() {
  const settingsQuery = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  const testCommand = useTestCustomCommand();
  const [configuringCustomIde, setConfiguringCustomIde] = useState(false);
  const [commandDraft, setCommandDraft] = useState<string | null>(null);

  const saveIde = (patch: UserSettingsPatch) =>
    updateSettings.mutate(patch, {
      onSuccess: () => {
        setConfiguringCustomIde(false);
        // A saved command replaces the draft; other IDE changes, and text typed
        // while the save ran, keep unsaved text.
        if (patch.customIdeCommand !== undefined) {
          setCommandDraft((draft) => (draft?.trim() === patch.customIdeCommand ? null : draft));
        }
      },
    });

  return (
    <IdeSettingsView
      query={settingsQuery}
      configuringCustomIde={configuringCustomIde}
      commandDraft={commandDraft}
      onCommandDraftChange={setCommandDraft}
      onIdeChange={(ide) => {
        // The select only renders once settings have loaded.
        const savedCommand = settingsQuery.data?.customIdeCommand ?? '';
        setConfiguringCustomIde(ide === 'custom');
        if (ide !== 'custom') {
          saveIde({ preferredIde: ide });
        } else if (savedCommand.trim()) {
          saveIde({ preferredIde: 'custom', customIdeCommand: savedCommand });
        }
      }}
      onSaveCommand={(customIdeCommand) => saveIde({ preferredIde: 'custom', customIdeCommand })}
      onTestCommand={(command) => {
        if (!command.trim()) {
          toast.error("Couldn't test the command. Enter a custom command first.");
          return;
        }
        testCommand.mutate({ customCommand: command });
      }}
      isSaving={updateSettings.isSaving}
      isSubmitting={updateSettings.isPending}
      isTesting={testCommand.isPending}
    />
  );
}
