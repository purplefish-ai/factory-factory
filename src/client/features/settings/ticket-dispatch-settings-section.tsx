import { useState } from 'react';
import { toast } from 'sonner';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingField, SettingsSection } from '@/client/components/settings-section';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { DEFAULT_TICKET_DISPATCH_PROMPT } from '@/shared/issue-start-prompt';

interface TicketDispatchSettingsViewProps {
  query: QueryStateQuery<Pick<UserSettings, 'ticketDispatchPrompt'>>;
  /** Unsaved prompt text; `null` shows the saved prompt. */
  draft: string | null;
  onDraftChange: (prompt: string) => void;
  /** Saves the trimmed, nonempty prompt. */
  onSave: (prompt: string) => void;
  onReset: () => void;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  /** True while a write from this section is pending. */
  isSubmitting: boolean;
}

export function TicketDispatchSettingsView({
  query,
  draft,
  onDraftChange,
  onSave,
  onReset,
  isSaving,
  isSubmitting,
}: TicketDispatchSettingsViewProps) {
  return (
    <SettingsSection
      title="Ticket dispatch prompt"
      description="Instructions for starting GitHub and Linear tickets. The ticket link is appended automatically."
      query={query}
      errorTitle="Couldn't load ticket dispatch settings"
    >
      {(settings) => {
        const saved = settings.ticketDispatchPrompt ?? DEFAULT_TICKET_DISPATCH_PROMPT;
        const value = draft ?? saved;
        return (
          <>
            <SettingField
              label="Prompt"
              htmlFor="ticket-dispatch-prompt"
              saving={isSaving('ticketDispatchPrompt')}
            >
              {/* Stays enabled while saving: disabling it would drop focus mid-edit. */}
              <Textarea
                id="ticket-dispatch-prompt"
                rows={6}
                maxLength={20_000}
                value={value}
                onChange={(event) => onDraftChange(event.target.value)}
              />
            </SettingField>
            <div className="flex gap-2">
              <Button
                pending={isSubmitting}
                pendingLabel="Saving…"
                disabled={!value.trim() || value === saved}
                onClick={() => onSave(value.trim())}
              >
                Save prompt
              </Button>
              <Button
                variant="outline"
                disabled={isSubmitting || settings.ticketDispatchPrompt == null}
                onClick={onReset}
              >
                Reset to default
              </Button>
            </div>
          </>
        );
      }}
    </SettingsSection>
  );
}

export function TicketDispatchSettingsSection() {
  const settingsQuery = useUserSettings();
  const update = useUpdateUserSettings();
  const [draft, setDraft] = useState<string | null>(null);

  const save = (ticketDispatchPrompt: string | null) => {
    const submitted = draft;
    update.mutate(
      { ticketDispatchPrompt },
      {
        onSuccess: () => {
          // The saved prompt replaces the draft it came from; text typed while
          // the save ran is newer and stays.
          setDraft((current) => (current === submitted ? null : current));
          toast.success('Ticket dispatch prompt saved.');
        },
      }
    );
  };

  return (
    <TicketDispatchSettingsView
      query={settingsQuery}
      draft={draft}
      onDraftChange={setDraft}
      onSave={save}
      onReset={() => save(null)}
      isSaving={update.isSaving}
      isSubmitting={update.isPending}
    />
  );
}
