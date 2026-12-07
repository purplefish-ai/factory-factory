import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal';
import { Link } from 'react-router';
import { FieldError } from '@/client/components/field-error';
import { QueryErrorState } from '@/client/components/query-error-state';
import { StatusCallout } from '@/client/components/status-callout';
import { type ScriptType, StartupScriptForm } from '@/client/features/project/startup-script-form';
import type {
  GithubVisibility,
  OrphanedRepositoryNotice,
} from '@/client/features/project/use-new-project';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Spinner } from '@/components/ui/spinner';

export interface NewProjectFormProps {
  error: string;
  /** Set when the GitHub repository exists but its project could not be created. */
  orphaned: OrphanedRepositoryNotice | null;
  name: string;
  setName: (value: string) => void;
  parentDir: string;
  setParentDir: (value: string) => void;
  /** Where the repository will be created, once the preview has answered. */
  previewPath: string | null;
  usesDefaultDirectory: boolean;
  /** Why creation cannot go ahead, shown under the name. */
  blockReason: string | null;
  /** The signed-in `gh` user; null when `gh` is missing or signed out. */
  githubUser: string | null;
  isCheckingAuth: boolean;
  authError: { message: string } | null;
  /** The auth check failed and its Retry is running. */
  isRetryingAuth: boolean;
  /** `gh` is not installed, so signing in cannot help. */
  githubCliMissing: boolean;
  onRetryAuth: () => void;
  onOpenTerminal: () => void;
  createRepository: boolean;
  setWantsRepository: (value: boolean) => void;
  visibility: GithubVisibility;
  setVisibility: (value: GithubVisibility) => void;
  scriptType: ScriptType;
  setScriptType: (value: ScriptType) => void;
  startupScript: string;
  setStartupScript: (value: string) => void;
  idPrefix: string;
  onSubmit: (e: React.FormEvent) => void;
  canSubmit: boolean;
  isSubmitting: boolean;
  submitLabel: string;
  submittingLabel: string;
  footerActions?: React.ReactNode;
  submitFullWidth?: boolean;
}

function OrphanedRepositoryBanner({ notice }: { notice: OrphanedRepositoryNotice }) {
  return (
    <StatusCallout tone="danger" role="alert" title="Couldn't create the project">
      <p>
        A repository was already created on GitHub and was not deleted
        {notice.url ? (
          <>
            :{' '}
            <a
              href={notice.url}
              target="_blank"
              rel="noreferrer"
              className="break-all font-mono underline"
            >
              {notice.url}
            </a>
          </>
        ) : null}
        . Delete it on GitHub, or clone it from the GitHub URL tab.
      </p>
      <p className="mt-1 text-muted-foreground">{notice.message}</p>
    </StatusCallout>
  );
}

function GithubRepositoryOption(props: NewProjectFormProps) {
  const { githubUser, isCheckingAuth, authError, idPrefix } = props;

  if (isCheckingAuth) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Spinner className="size-4" aria-hidden="true" />
        <span>Checking GitHub authentication…</span>
      </div>
    );
  }

  if (githubUser === null) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <Checkbox id={`${idPrefix}-publish`} checked={false} disabled />
          <Label htmlFor={`${idPrefix}-publish`} className="font-normal text-muted-foreground">
            Create a private repository on GitHub
          </Label>
        </div>
        {authError ? (
          <QueryErrorState
            title="Couldn't check GitHub authentication"
            error={authError}
            onRetry={props.onRetryAuth}
            isRetrying={props.isRetryingAuth}
            className="p-0"
          />
        ) : props.githubCliMissing ? (
          <p className="text-xs text-muted-foreground">
            The GitHub CLI (gh) isn't installed. Install it from{' '}
            <a href="https://cli.github.com" target="_blank" rel="noreferrer" className="underline">
              cli.github.com
            </a>{' '}
            to create a repository for this project.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Sign in to GitHub to create a repository for this project.
          </p>
        )}
        {props.githubCliMissing ? null : (
          <Button type="button" variant="outline" size="sm" onClick={props.onOpenTerminal}>
            <TerminalIcon />
            Open Terminal to Login
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${idPrefix}-publish`}
          className="mt-0.5"
          checked={props.createRepository}
          onCheckedChange={(checked) => props.setWantsRepository(checked === true)}
        />
        <Label
          htmlFor={`${idPrefix}-publish`}
          className="cursor-pointer break-words font-normal leading-snug"
        >
          Create a {props.visibility} repository on GitHub as{' '}
          <span className="font-mono font-medium">{githubUser}</span>
        </Label>
      </div>
      {props.createRepository ? (
        <RadioGroup
          value={props.visibility}
          onValueChange={(value) => props.setVisibility(value as GithubVisibility)}
          className="grid-cols-1 gap-2 pl-6 sm:grid-cols-2 sm:gap-4"
          aria-label="Repository visibility"
        >
          <div className="flex items-start gap-2">
            <RadioGroupItem value="private" id={`${idPrefix}-private`} className="mt-0.5" />
            <Label htmlFor={`${idPrefix}-private`} className="cursor-pointer font-normal">
              Private
            </Label>
          </div>
          <div className="flex items-start gap-2">
            <RadioGroupItem value="public" id={`${idPrefix}-public`} className="mt-0.5" />
            <Label htmlFor={`${idPrefix}-public`} className="cursor-pointer font-normal">
              Public
            </Label>
          </div>
        </RadioGroup>
      ) : null}
    </div>
  );
}

export function NewProjectForm(props: NewProjectFormProps) {
  const { idPrefix, footerActions, submitFullWidth = false } = props;
  const submit = (
    <Button
      type="submit"
      className={footerActions || !submitFullWidth ? undefined : 'w-full'}
      pending={props.isSubmitting}
      pendingLabel={props.submittingLabel}
      disabled={!props.canSubmit}
    >
      {props.submitLabel}
    </Button>
  );

  return (
    <form onSubmit={props.onSubmit} className="space-y-4">
      {props.error && (
        <StatusCallout tone="danger" role="alert">
          {props.error}
        </StatusCallout>
      )}
      {props.orphaned ? <OrphanedRepositoryBanner notice={props.orphaned} /> : null}

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-name`}>Project name</Label>
        <Input
          type="text"
          id={`${idPrefix}-name`}
          value={props.name}
          onChange={(e) => props.setName(e.target.value)}
          placeholder="My App"
          autoFocus
          aria-describedby={`${idPrefix}-location`}
        />
        <div id={`${idPrefix}-location`} className="space-y-1 text-xs">
          {props.blockReason ? (
            <FieldError size="sm">{props.blockReason}</FieldError>
          ) : props.previewPath ? (
            <p className="text-muted-foreground">
              Will create{' '}
              <span className="break-all font-mono font-medium">{props.previewPath}</span>
              {props.usesDefaultDirectory ? (
                <>
                  {' '}
                  · {/* A new tab, so the name and startup script typed here are kept. */}
                  <Link to="/admin" target="_blank" rel="noreferrer" className="underline">
                    Change default directory
                  </Link>
                </>
              ) : null}
            </p>
          ) : (
            <p className="text-muted-foreground">
              A new git repository is created for the project.
            </p>
          )}
        </div>
      </div>

      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="-ml-2">
            <CaretDownIcon />
            Advanced
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 pt-2">
          <Label htmlFor={`${idPrefix}-parent`}>Parent directory</Label>
          <Input
            type="text"
            id={`${idPrefix}-parent`}
            value={props.parentDir}
            onChange={(e) => props.setParentDir(e.target.value)}
            className="font-mono"
            placeholder="Default directory from Settings"
          />
          <p className="text-xs text-muted-foreground">
            The project gets its own folder inside this directory. Leave empty to use the default
            directory.
          </p>
        </CollapsibleContent>
      </Collapsible>

      <GithubRepositoryOption {...props} />

      <StartupScriptForm
        scriptType={props.scriptType}
        onScriptTypeChange={props.setScriptType}
        startupScript={props.startupScript}
        onStartupScriptChange={props.setStartupScript}
        idPrefix={idPrefix}
      />

      {footerActions ? (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-4">
          {footerActions}
          {submit}
        </div>
      ) : (
        submit
      )}
    </form>
  );
}
