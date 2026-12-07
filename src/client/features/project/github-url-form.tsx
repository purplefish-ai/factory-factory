import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal';
import { WarningIcon } from '@phosphor-icons/react/dist/csr/Warning';
import { QueryErrorState, QueryRefreshError } from '@/client/components/query-error-state';
import { StatusCallout } from '@/client/components/status-callout';
import { type ScriptType, StartupScriptForm } from '@/client/features/project/startup-script-form';
import { useInitialFocus } from '@/client/features/project/use-initial-focus';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';

type AuthStatusProps = {
  authStatus: { authenticated: boolean; user?: string; error?: string } | undefined;
  isCheckingAuth: boolean;
  authError: { message: string } | null;
  onRetryAuth: () => void;
  /** True while a Retry of a failed auth check is in flight. */
  isRetryingAuth: boolean;
  onOpenTerminal: () => void;
};

/** A failed recheck keeps the cached status under a notice. */
function AuthStatusSection(props: AuthStatusProps) {
  return (
    <>
      {props.authError && props.authStatus ? (
        <QueryRefreshError
          title="Couldn't refresh GitHub authentication"
          error={props.authError}
          onRetry={props.onRetryAuth}
          isRetrying={props.isRetryingAuth}
          className="rounded-md border"
        />
      ) : null}
      <AuthStatusDetail {...props} />
    </>
  );
}

function AuthStatusDetail({
  authStatus,
  isCheckingAuth,
  authError,
  onRetryAuth,
  isRetryingAuth,
  onOpenTerminal,
}: AuthStatusProps) {
  if (!authStatus && authError) {
    return (
      <QueryErrorState
        title="Couldn't check GitHub authentication"
        error={authError}
        onRetry={onRetryAuth}
        isRetrying={isRetryingAuth}
        className="p-0"
      />
    );
  }

  if (isCheckingAuth) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <span>Checking GitHub authentication…</span>
        </div>
      </div>
    );
  }

  if (!authStatus) {
    return null;
  }

  if (authStatus.authenticated) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm text-success">
          <CheckCircleIcon className="size-4" />
          <span>Authenticated{authStatus.user ? ` as ${authStatus.user}` : ''}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm text-warning">
        <WarningIcon className="size-4" />
        <span>Not authenticated — private repos will fail to clone</span>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={onOpenTerminal}>
        <TerminalIcon />
        Open Terminal to Login
      </Button>
    </div>
  );
}

export interface GithubUrlFormProps {
  error: string;
  githubUrl: string;
  setGithubUrl: (value: string) => void;
  parsedRepo: { owner: string; repo: string } | null;
  authStatus: { authenticated: boolean; user?: string; error?: string } | undefined;
  isCheckingAuth: boolean;
  /** The auth check failed; shown with Retry instead of hiding the section. */
  authError: { message: string } | null;
  onRetryAuth: () => void;
  isRetryingAuth: boolean;
  onOpenTerminal: () => void;
  scriptType: ScriptType;
  setScriptType: (value: ScriptType) => void;
  startupScript: string;
  setStartupScript: (value: string) => void;
  idPrefix: string;
  onSubmit: (e: React.FormEvent) => void;
  isSubmitting: boolean;
  submitLabel: string;
  submittingLabel: string;
  footerActions?: React.ReactNode;
  submitFullWidth?: boolean;
}

export function GithubUrlForm({
  error,
  githubUrl,
  setGithubUrl,
  parsedRepo,
  authStatus,
  isCheckingAuth,
  authError,
  onRetryAuth,
  isRetryingAuth,
  onOpenTerminal,
  scriptType,
  setScriptType,
  startupScript,
  setStartupScript,
  idPrefix,
  onSubmit,
  isSubmitting,
  submitLabel,
  submittingLabel,
  footerActions,
  submitFullWidth = false,
}: GithubUrlFormProps) {
  const urlInputRef = useInitialFocus<HTMLInputElement>();
  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {error && (
        <StatusCallout tone="danger" role="alert">
          {error}
        </StatusCallout>
      )}

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-githubUrl`}>GitHub Repository URL</Label>
        <Input
          type="text"
          id={`${idPrefix}-githubUrl`}
          value={githubUrl}
          onChange={(e) => setGithubUrl(e.target.value)}
          className="font-mono"
          placeholder="https://github.com/owner/repo or git@github.com:owner/repo"
          ref={urlInputRef}
        />
        {parsedRepo && githubUrl.trim() && (
          <p className="text-xs text-muted-foreground">
            Will clone{' '}
            <span className="font-mono font-medium">
              {parsedRepo.owner}/{parsedRepo.repo}
            </span>
          </p>
        )}
        {githubUrl.trim() && !parsedRepo && (
          <p className="text-xs text-destructive">
            Invalid GitHub URL. Use HTTPS (https://github.com/owner/repo) or SSH
            (git@github.com:owner/repo) format
          </p>
        )}
      </div>

      <AuthStatusSection
        authStatus={authStatus}
        isCheckingAuth={isCheckingAuth}
        authError={authError}
        onRetryAuth={onRetryAuth}
        isRetryingAuth={isRetryingAuth}
        onOpenTerminal={onOpenTerminal}
      />

      <StartupScriptForm
        scriptType={scriptType}
        onScriptTypeChange={setScriptType}
        startupScript={startupScript}
        onStartupScriptChange={setStartupScript}
        idPrefix={idPrefix}
      />

      {footerActions ? (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end sm:gap-4">
          {footerActions}
          <Button
            type="submit"
            pending={isSubmitting}
            pendingLabel={submittingLabel}
            disabled={!parsedRepo}
          >
            {submitLabel}
          </Button>
        </div>
      ) : (
        <Button
          type="submit"
          className={submitFullWidth ? 'w-full' : undefined}
          pending={isSubmitting}
          pendingLabel={submittingLabel}
          disabled={!parsedRepo}
        >
          {submitLabel}
        </Button>
      )}
    </form>
  );
}
