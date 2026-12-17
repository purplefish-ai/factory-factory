import { ShieldWarningIcon } from '@phosphor-icons/react/dist/csr/ShieldWarning';
import type { ReactNode } from 'react';
import { ProviderCliWarning } from '@/client/components/provider-cli-warning';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingRow, SettingSelect, SettingsSection } from '@/client/components/settings-section';
import {
  type ProviderOptions,
  type UserSettings,
  type UserSettingsPatch,
  useProviderOptions,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { Switch } from '@/components/ui/switch';
import { PROVIDER_OPTIONS, withSavedOption } from './provider-model-options';

const CONCURRENT_REVIEW_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((count) => ({
  value: String(count),
  label: String(count),
}));

type ModelOptions = ProviderOptions['CLAUDE']['models'];

interface AdversarialReviewViewProps {
  query: QueryStateQuery<
    Pick<
      UserSettings,
      | 'reviewerSessionProvider'
      | 'reviewerClaudeModel'
      | 'reviewerCodexModel'
      | 'postReviewToGitHub'
      | 'maxConcurrentChildReviews'
    >
  >;
  /** Model catalogs; `undefined` while loading or failed, so only saved models are listed. */
  claudeModels: ModelOptions | undefined;
  codexModels: ModelOptions | undefined;
  /** Shown below the provider select, e.g. `ProviderCliWarning`, which reads CLI health itself. */
  renderProviderWarning: (provider: UserSettings['reviewerSessionProvider']) => ReactNode;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  onUpdate: (patch: UserSettingsPatch) => void;
}

export function AdversarialReviewView({
  query,
  claudeModels,
  codexModels,
  renderProviderWarning,
  isSaving,
  onUpdate,
}: AdversarialReviewViewProps) {
  return (
    <SettingsSection
      title="Adversarial review"
      icon={<ShieldWarningIcon className="size-5" />}
      description="Review an open PR with a different provider/model than the one that built it — e.g. build with Claude, review with Codex."
      query={query}
      errorTitle="Couldn't load adversarial review settings"
    >
      {(settings) => {
        const claudeModel = settings.reviewerClaudeModel ?? 'sonnet';
        const codexModel = settings.reviewerCodexModel ?? 'default';
        return (
          <>
            <div className="space-y-3">
              <SettingSelect
                id="reviewer-provider"
                label="Reviewer provider"
                saving={isSaving('reviewerSessionProvider')}
                value={settings.reviewerSessionProvider}
                options={PROVIDER_OPTIONS}
                onValueChange={(value) => onUpdate({ reviewerSessionProvider: value })}
              />
              {renderProviderWarning(settings.reviewerSessionProvider)}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <SettingSelect
                id="reviewer-claude-model"
                label="Claude reviewer model"
                saving={isSaving('reviewerClaudeModel')}
                value={claudeModel}
                options={withSavedOption(claudeModels, claudeModel)}
                onValueChange={(value) => onUpdate({ reviewerClaudeModel: value })}
              />
              <SettingSelect
                id="reviewer-codex-model"
                label="Codex reviewer model"
                saving={isSaving('reviewerCodexModel')}
                value={codexModel}
                options={withSavedOption(codexModels, codexModel)}
                onValueChange={(value) => onUpdate({ reviewerCodexModel: value })}
              />
            </div>

            <SettingRow
              label="Post reviews to GitHub"
              htmlFor="post-review-to-github"
              description="Post the review as a summary plus inline comments on the PR. Off runs the review in-app only."
              saving={isSaving('postReviewToGitHub')}
            >
              <Switch
                id="post-review-to-github"
                checked={settings.postReviewToGitHub}
                onCheckedChange={(checked) => onUpdate({ postReviewToGitHub: checked })}
              />
            </SettingRow>

            <SettingSelect
              id="max-concurrent-child-reviews"
              label="Parallel reviews for child workspaces"
              description="How many reviews a parent's “review children” batch runs at once; the rest wait their turn, and each child runs one at a time."
              saving={isSaving('maxConcurrentChildReviews')}
              value={String(settings.maxConcurrentChildReviews)}
              options={CONCURRENT_REVIEW_OPTIONS}
              onValueChange={(value) => onUpdate({ maxConcurrentChildReviews: Number(value) })}
            />
          </>
        );
      }}
    </SettingsSection>
  );
}

export function AdversarialReviewSection() {
  const settingsQuery = useUserSettings();
  const { data: providerOptions } = useProviderOptions();
  const updateSettings = useUpdateUserSettings();
  return (
    <AdversarialReviewView
      query={settingsQuery}
      claudeModels={providerOptions?.CLAUDE.models}
      codexModels={providerOptions?.CODEX.models}
      renderProviderWarning={(provider) => <ProviderCliWarning provider={provider} />}
      isSaving={updateSettings.isSaving}
      onUpdate={(patch) => updateSettings.mutate(patch)}
    />
  );
}
