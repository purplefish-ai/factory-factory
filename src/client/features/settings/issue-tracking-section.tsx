import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { LinkIcon } from '@phosphor-icons/react/dist/csr/Link';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { z } from 'zod';
import { SETTING_FIELD_WIDTH, SettingsSection } from '@/client/components/settings-section';
import { StatusChip } from '@/client/components/status-indicators';
import { runInBackground } from '@/client/lib/background-task';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { IssueProvider } from '@/shared/core/enums';
import type {
  IssueTrackerConfig,
  PublicIssueTrackerConfig,
  PublicLinearConfig,
} from '@/shared/schemas/issue-tracker-config.schema';
import { type LinearKeyValidation, useIssueTracking } from './use-issue-tracking';

const IssueProviderSchema = z.enum(IssueProvider);

function LinearConfigFields({
  projectId,
  linearConfig,
  onSave,
  isSaving,
  validateKey,
  isValidating,
}: {
  projectId: string;
  linearConfig: PublicLinearConfig | null;
  onSave: (config: IssueTrackerConfig) => Promise<void>;
  isSaving: boolean;
  validateKey: (apiKey: string) => Promise<LinearKeyValidation>;
  isValidating: boolean;
}) {
  const [apiKey, setApiKey] = useState('');
  const [viewerName, setViewerName] = useState<string | null>(linearConfig?.viewerName ?? null);
  const [teams, setTeams] = useState<Array<{ id: string; name: string; key: string }>>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const formGeneration = useRef(0);

  const resetValidation = () => {
    formGeneration.current += 1;
    setViewerName(null);
    setTeams([]);
    setSelectedTeamId(null);
  };

  const handleApiKeyChange = (value: string) => {
    setApiKey(value);
    resetValidation();
  };

  const handleValidate = async () => {
    resetValidation();
    const generation = formGeneration.current;
    try {
      const result = await validateKey(apiKey);
      // Key edits and newer validations supersede this response, even if the key changes back.
      if (generation !== formGeneration.current) {
        return;
      }
      if (result.valid) {
        setViewerName(result.viewerName ?? null);
        setTeams(result.teams ?? []);
      } else {
        toast.error(
          `Couldn't validate issue tracking credentials. ${result.error ?? 'Unknown error'}`
        );
      }
    } catch (error) {
      if (generation === formGeneration.current) {
        toast.error(
          `Couldn't validate issue tracking credentials. ${error instanceof Error ? error.message : 'Unknown error'}`
        );
      }
    }
  };

  const handleSave = async () => {
    const selectedTeam = teams.find((t) => t.id === selectedTeamId);
    if (!(selectedTeam && viewerName)) {
      return;
    }
    const generation = ++formGeneration.current;
    try {
      await onSave({
        linear: {
          apiKey,
          teamId: selectedTeam.id,
          teamName: `${selectedTeam.name} (${selectedTeam.key})`,
          viewerName,
        },
      });
      // A completed save must not clear edits or validation started since submission.
      if (generation === formGeneration.current) {
        handleApiKeyChange('');
      }
    } catch {
      // The mutation reports the error; retain the validated form for retry.
    }
  };

  const isValidated = viewerName !== null;
  const hasTeamChoices = teams.length > 0;
  const hasStoredKey = linearConfig?.hasApiKey ?? false;
  const storedTeamName = linearConfig?.teamName ?? null;

  return (
    <>
      <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-end">
        <div className="min-w-0 space-y-1.5">
          <div className="flex items-center gap-2">
            <Label htmlFor={`api-key-${projectId}`}>API key</Label>
            {isValidated && (
              <span className="flex items-center gap-1 text-xs text-success">
                <CheckCircleIcon className="w-3 h-3" />
                Connected as {viewerName}
              </span>
            )}
          </div>
          <Input
            id={`api-key-${projectId}`}
            type="password"
            value={apiKey}
            onChange={(e) => handleApiKeyChange(e.target.value)}
            placeholder={hasStoredKey ? '••••••••••••••••••••' : 'lin_api_...'}
            className={`font-mono text-sm ${SETTING_FIELD_WIDTH}`}
          />
        </div>
        <Button
          variant="outline"
          onClick={() => {
            runInBackground(handleValidate(), "Couldn't update issue tracking.");
          }}
          pending={isValidating}
          pendingLabel="Validating…"
          disabled={!apiKey}
        >
          Validate
        </Button>
      </div>

      {isValidated && hasTeamChoices && (
        <>
          <div className="min-w-0 space-y-1.5">
            <Label>Team</Label>
            <Select
              value={selectedTeamId ?? ''}
              onValueChange={(value) => {
                formGeneration.current += 1;
                setSelectedTeamId(value);
              }}
            >
              <SelectTrigger className={SETTING_FIELD_WIDTH}>
                <SelectValue placeholder="Select a team" />
              </SelectTrigger>
              <SelectContent>
                {teams.map((team) => (
                  <SelectItem key={team.id} value={team.id}>
                    {team.name} ({team.key})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            onClick={() => {
              runInBackground(handleSave(), "Couldn't update issue tracking.");
            }}
            pending={isSaving}
            pendingLabel="Saving…"
            disabled={!selectedTeamId}
            className="self-end"
          >
            Save
          </Button>
        </>
      )}

      {storedTeamName && !hasTeamChoices && (
        <p className="text-sm text-muted-foreground self-end pb-2">Team: {storedTeamName}</p>
      )}

      {!isValidated && (
        <p className="text-xs text-muted-foreground mt-2 basis-full">
          Create a personal API key at{' '}
          <a
            href="https://linear.app/settings/api"
            target="_blank"
            rel="noopener noreferrer"
            className="underline"
          >
            linear.app/settings/api
          </a>
        </p>
      )}
    </>
  );
}

interface ProjectIssueTrackingViewProps {
  projectId: string;
  projectName: string;
  /** The chosen provider, shown before its save is confirmed. */
  provider: string;
  issueTrackerConfig: PublicIssueTrackerConfig | null;
  onProviderChange: (provider: IssueProvider) => void;
  isSavingProvider: boolean;
  onLinearSave: (config: IssueTrackerConfig) => Promise<void>;
  isSavingLinear: boolean;
  validateLinearKey: (apiKey: string) => Promise<LinearKeyValidation>;
  isValidatingLinearKey: boolean;
}

export function ProjectIssueTrackingView({
  projectId,
  projectName,
  provider,
  issueTrackerConfig,
  onProviderChange,
  isSavingProvider,
  onLinearSave,
  isSavingLinear,
  validateLinearKey,
  isValidatingLinearKey,
}: ProjectIssueTrackingViewProps) {
  const isLinear = provider === IssueProvider.LINEAR;
  const isConfigured = !isLinear || issueTrackerConfig?.linear != null;

  return (
    <SettingsSection
      title="Issue tracking"
      headingLevel={4}
      icon={<LinkIcon className="h-5 w-5" />}
      description={
        <span className="[overflow-wrap:anywhere]">
          Configure GitHub Issues or Linear for {projectName}
        </span>
      }
    >
      <div className="flex items-center gap-2">
        {isConfigured && (
          <StatusChip tone="success" icon={CheckCircleIcon} size="md">
            {isLinear ? 'Linear' : 'GitHub'}
          </StatusChip>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor={`issue-provider-${projectId}`}>Issue provider</Label>
          <Select
            value={provider}
            onValueChange={(value) => {
              const chosen = IssueProviderSchema.safeParse(value);
              if (chosen.success) {
                onProviderChange(chosen.data);
              }
            }}
            disabled={isSavingProvider || isSavingLinear}
          >
            <SelectTrigger id={`issue-provider-${projectId}`} className={SETTING_FIELD_WIDTH}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={IssueProvider.GITHUB}>GitHub Issues</SelectItem>
              <SelectItem value={IssueProvider.LINEAR}>Linear Issues</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {isLinear && (
          <LinearConfigFields
            projectId={projectId}
            linearConfig={issueTrackerConfig?.linear ?? null}
            onSave={onLinearSave}
            isSaving={isSavingLinear}
            validateKey={validateLinearKey}
            isValidating={isValidatingLinearKey}
          />
        )}
      </div>
    </SettingsSection>
  );
}

export function ProjectIssueTrackingCard({
  projectId,
  projectName,
  currentProvider,
  issueTrackerConfig,
}: {
  projectId: string;
  projectName: string;
  currentProvider: string;
  issueTrackerConfig: PublicIssueTrackerConfig | null;
}) {
  const tracking = useIssueTracking(projectId, currentProvider);
  return (
    <ProjectIssueTrackingView
      projectId={projectId}
      projectName={projectName}
      provider={tracking.provider}
      issueTrackerConfig={issueTrackerConfig}
      onProviderChange={tracking.changeProvider}
      isSavingProvider={tracking.isSavingProvider}
      onLinearSave={tracking.saveLinear}
      isSavingLinear={tracking.isSavingLinear}
      validateLinearKey={tracking.validateLinearKey}
      isValidatingLinearKey={tracking.isValidatingLinearKey}
    />
  );
}
