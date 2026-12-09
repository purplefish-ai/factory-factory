import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { toast } from 'sonner';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingRow, SettingSelect, SettingsSection } from '@/client/components/settings-section';
import { trpc } from '@/client/data/trpc';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { RatchetWrenchIcon } from '@/client/features/workspace';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

const REVIEW_TRIGGER_OPTIONS = [
  { value: 'CHANGES_REQUESTED', label: 'Changes requested and unresolved threads' },
  { value: 'ALL_REVIEW_FEEDBACK', label: 'All review feedback' },
] as const;

function useTriggerRatchetCheck() {
  return trpc.admin.triggerRatchetCheck.useMutation({
    onSuccess: (result) => {
      toast.success(
        `PR check completed: ${result.checked} checked, ${result.stateChanges} state changes, ${result.actionsTriggered} updates queued`
      );
    },
    onError: (error) => {
      toast.error(`Couldn't check PR updates. ${error.message}`);
    },
  });
}

interface RatchetSettingsViewProps {
  query: QueryStateQuery<
    Pick<UserSettings, 'ratchetEnabled' | 'ratchetReviewTriggerMode' | 'ratchetReplyToPrComments'>
  >;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  onUpdate: (patch: UserSettingsPatch) => void;
  /** Checks every monitored PR now. */
  onCheckNow: () => void;
  isChecking: boolean;
}

export function RatchetSettingsView({
  query,
  isSaving,
  onUpdate,
  onCheckNow,
  isChecking,
}: RatchetSettingsViewProps) {
  return (
    <SettingsSection
      title="PR updates"
      icon={<RatchetWrenchIcon enabled className="size-5" iconClassName="size-3.5" />}
      description="Queue CI, review and merge-conflict updates in the main conversation for its next turn"
      query={query}
      errorTitle="Couldn't load PR update settings"
    >
      {(settings) => (
        <>
          <div className="rounded-md border bg-muted/40 p-3 space-y-1.5">
            <p className="text-sm text-muted-foreground">
              When a workspace has an open pull request, Factory Factory can automatically:
            </p>
            <ul className="text-sm text-muted-foreground list-disc list-inside space-y-0.5 ml-2">
              <li>Queue failing CI checks for the next turn</li>
              <li>Queue actionable code review feedback</li>
            </ul>
          </div>

          <SettingRow
            label="Default for new workspaces"
            htmlFor="ratchet-enabled"
            description="Turn on PR updates for new workspaces. Event agent workspaces start with them off. You can still change it per workspace."
            saving={isSaving('ratchetEnabled')}
          >
            <Switch
              id="ratchet-enabled"
              checked={settings.ratchetEnabled}
              onCheckedChange={(checked) => onUpdate({ ratchetEnabled: checked })}
            />
          </SettingRow>

          <SettingSelect
            id="ratchet-review-trigger"
            label="Review feedback trigger"
            description="All review feedback also lets top-level commented review summaries queue updates. Ordinary PR conversation comments do not queue updates."
            saving={isSaving('ratchetReviewTriggerMode')}
            value={settings.ratchetReviewTriggerMode}
            options={REVIEW_TRIGGER_OPTIONS}
            onValueChange={(value) => onUpdate({ ratchetReviewTriggerMode: value })}
          />

          <SettingRow
            label="Reply to PR comments"
            htmlFor="ratchet-reply-to-pr-comments"
            description="Allow the main session to reply on review threads when it addresses feedback"
            saving={isSaving('ratchetReplyToPrComments')}
          >
            <Switch
              id="ratchet-reply-to-pr-comments"
              checked={settings.ratchetReplyToPrComments}
              onCheckedChange={(checked) => onUpdate({ ratchetReplyToPrComments: checked })}
            />
          </SettingRow>

          <SettingRow
            className="border-t pt-4"
            label="Manual check"
            description="Check monitored PRs and queue actionable updates"
          >
            <Button
              variant="outline"
              size="sm"
              onClick={onCheckNow}
              pending={isChecking}
              pendingLabel="Checking…"
            >
              <ArrowsClockwiseIcon />
              Check all PRs now
            </Button>
          </SettingRow>
        </>
      )}
    </SettingsSection>
  );
}

export function RatchetSettingsSection() {
  const settingsQuery = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  const triggerRatchetCheck = useTriggerRatchetCheck();
  return (
    <RatchetSettingsView
      query={settingsQuery}
      isSaving={updateSettings.isSaving}
      onUpdate={(patch) => updateSettings.mutate(patch)}
      onCheckNow={() => triggerRatchetCheck.mutate()}
      isChecking={triggerRatchetCheck.isPending}
    />
  );
}
