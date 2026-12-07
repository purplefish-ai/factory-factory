import { useState } from 'react';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingField, SettingsSection } from '@/client/components/settings-section';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface NewProjectDirectoryViewProps {
  query: QueryStateQuery<Pick<UserSettings, 'newProjectDirectory'>>;
  /** Unsaved text; `null` shows the saved directory. */
  draft: string | null;
  onDraftChange: (value: string) => void;
  /** Saves the trimmed, nonempty directory. */
  onSave: (directory: string) => void;
  /** Clears the saved directory so the built-in folder is used again. */
  onReset: () => void;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  /** True while a write from this section is pending. */
  isSubmitting: boolean;
}

export function NewProjectDirectoryView({
  query,
  draft,
  onDraftChange,
  onSave,
  onReset,
  isSaving,
  isSubmitting,
}: NewProjectDirectoryViewProps) {
  return (
    <SettingsSection
      title="New projects"
      description="Where projects you create in the app are stored"
      query={query}
      errorTitle="Couldn't load new project settings"
    >
      {(settings) => {
        const saved = settings.newProjectDirectory ?? '';
        const value = draft ?? saved;
        const trimmed = value.trim();
        return (
          <SettingField
            label="Default directory"
            htmlFor="new-project-directory"
            saving={isSaving('newProjectDirectory')}
            description={
              saved
                ? 'Each new project gets its own folder inside this directory. It is created on first use.'
                : 'Leave empty to use the built-in folder. Each new project gets its own folder inside the directory you choose, which is created on first use.'
            }
          >
            <form
              className="flex flex-col gap-2 sm:flex-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (trimmed && trimmed !== saved) {
                  onSave(trimmed);
                }
              }}
            >
              {/* Stays enabled while saving: disabling it would drop focus mid-edit. */}
              <Input
                id="new-project-directory"
                value={value}
                onChange={(event) => onDraftChange(event.target.value)}
                placeholder="~/code"
                className="font-mono text-sm flex-1"
              />
              <Button
                type="submit"
                pending={isSubmitting}
                pendingLabel="Saving…"
                disabled={!trimmed || trimmed === saved}
              >
                Save
              </Button>
              {saved || draft !== null ? (
                <Button type="button" variant="outline" onClick={onReset} disabled={isSubmitting}>
                  Reset
                </Button>
              ) : null}
            </form>
          </SettingField>
        );
      }}
    </SettingsSection>
  );
}

export function NewProjectDirectorySection() {
  const settingsQuery = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <NewProjectDirectoryView
      query={settingsQuery}
      draft={draft}
      onDraftChange={setDraft}
      onSave={(directory) =>
        updateSettings.mutate(
          { newProjectDirectory: directory },
          // The server stores the expanded, absolute form; show that, not the draft.
          // Keep text typed while the save ran; it is a newer draft, not this one.
          {
            onSuccess: () =>
              setDraft((current) => (current?.trim() === directory ? null : current)),
          }
        )
      }
      onReset={() => {
        setDraft(null);
        if (settingsQuery.data?.newProjectDirectory) {
          updateSettings.mutate({ newProjectDirectory: null });
        }
      }}
      isSaving={updateSettings.isSaving}
      isSubmitting={updateSettings.isPending}
    />
  );
}
