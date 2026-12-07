import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { lazy, Suspense, useEffect, useState } from 'react';
import { StatusCallout } from '@/client/components/status-callout';
import { StatusIcon } from '@/client/components/status-indicators';
import { useCLIHealth } from '@/client/data/cli-health-queries';
import { useCLIHealthRefresh } from '@/client/data/use-cli-health-refresh';
import { ErrorBoundary } from '@/client/error-boundary';
import { useClaudeAccounts } from '@/client/features/claude-accounts';
import { runInBackground } from '@/client/lib/background-task';
import { readStorageItem, removeStorageItem, writeStorageItem } from '@/client/lib/browser-storage';
import { Button } from '@/components/ui/button';

const SetupTerminalModal = lazy(() =>
  import('@/client/features/project').then((m) => ({ default: m.SetupTerminalModal }))
);

const CLI_HEALTH_WARNING_DISMISSED_KEY = 'ff_cli_health_warning_dismissed';

// Ghost buttons on the warning strip keep its tone, as ProviderCliWarning's recheck does.
const WARNING_BUTTON_CLASSES = 'text-warning hover:bg-warning/10 hover:text-warning';

export interface HealthIssue {
  title: string;
  description: string;
  link?: string;
  linkLabel?: string;
  signInProvider?: 'CLAUDE';
}

interface CliHealthForBanner {
  claude: {
    isInstalled: boolean;
    isAuthenticated?: boolean;
    isOutdated?: boolean;
    version?: string;
    latestVersion?: string;
  };
  codex: {
    isInstalled: boolean;
    isAuthenticated?: boolean;
    isOutdated?: boolean;
    version?: string;
    latestVersion?: string;
  };
  github: { isInstalled: boolean; isAuthenticated: boolean };
}

export function collectIssues(
  health: CliHealthForBanner,
  suppressClaudeSignIn = false
): HealthIssue[] {
  const issues: HealthIssue[] = [];

  if (!health.claude.isInstalled) {
    issues.push({
      title: 'Claude runtime unavailable',
      description: 'Update or reinstall Factory Factory to restore its bundled Claude runtime.',
    });
  } else if (health.claude.isAuthenticated === false && !suppressClaudeSignIn) {
    issues.push({
      title: 'Claude sign-in required',
      signInProvider: 'CLAUDE',
      description:
        'Use Sign in to Claude to open the setup terminal. If ff is installed, run "ff claude auth login".',
    });
  }

  if (!health.github.isInstalled) {
    issues.push({
      title: 'GitHub CLI not installed',
      description: 'Install the GitHub CLI (gh) to enable PR management features.',
      link: 'https://cli.github.com/',
      linkLabel: 'Install',
    });
  } else if (!health.github.isAuthenticated) {
    issues.push({
      title: 'GitHub sign-in required',
      description:
        'Run "gh auth refresh -h github.com" or "gh auth login" in your terminal to authenticate with GitHub.',
    });
  }

  return issues;
}

export function getCLIHealthWarningFingerprint(issues: HealthIssue[]): string {
  return JSON.stringify(
    issues.map((issue) => ({
      title: issue.title,
      description: issue.description,
      link: issue.link ?? null,
      linkLabel: issue.linkLabel ?? null,
    }))
  );
}

export function readDismissedCLIHealthWarningFingerprint(): string | null {
  return readStorageItem(CLI_HEALTH_WARNING_DISMISSED_KEY);
}

export function isCLIHealthWarningDismissed(fingerprint: string): boolean {
  return readDismissedCLIHealthWarningFingerprint() === fingerprint;
}

/** Best effort: the banner stays dismissed for this page when storage refuses it. */
export function rememberDismissedCLIHealthWarning(fingerprint: string) {
  writeStorageItem(CLI_HEALTH_WARNING_DISMISSED_KEY, fingerprint);
}

export function forgetDismissedCLIHealthWarning() {
  removeStorageItem(CLI_HEALTH_WARNING_DISMISSED_KEY);
}

export function CLIHealthBannerContent({
  issues,
  isRefetching,
  onRecheck,
  onDismiss,
  onSignIn,
}: {
  issues: HealthIssue[];
  isRefetching: boolean;
  onRecheck: () => void;
  onDismiss: () => void;
  onSignIn?: (provider: 'CLAUDE') => void;
}) {
  if (issues.length === 0) {
    return null;
  }

  return (
    <StatusCallout
      role="alert"
      tone="warning"
      variant="strip"
      size="sm"
      icon={false}
      align="start"
      className="shrink-0 py-2 sm:px-4"
      action={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={onRecheck}
            pending={isRefetching}
            className={WARNING_BUTTON_CLASSES}
          >
            <ArrowsClockwiseIcon className="size-3.5" />
            Recheck
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={onDismiss}
            className={WARNING_BUTTON_CLASSES}
          >
            <XIcon className="size-4" />
            <span className="sr-only">Dismiss</span>
          </Button>
        </>
      }
    >
      <ul className="space-y-2">
        {issues.map((issue) => (
          <li key={issue.title} className="flex items-start gap-2">
            <StatusIcon tone="warning" className="size-4" />
            <div className="min-w-0 space-y-0.5">
              <p className="font-medium">{issue.title}</p>
              <p className="[overflow-wrap:anywhere]">
                {issue.description}
                {issue.signInProvider && onSignIn && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="ml-2"
                    onClick={() => onSignIn('CLAUDE')}
                  >
                    Sign in to Claude
                  </Button>
                )}
                {issue.link && (
                  <a
                    href={issue.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-2 inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:no-underline"
                  >
                    {issue.linkLabel ?? 'Install'}
                    <ArrowSquareOutIcon className="size-3" />
                  </a>
                )}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </StatusCallout>
  );
}

/**
 * Compact setup warnings for managed runtimes and CLI dependencies.
 * Shows on app launch and can be dismissed until the warning content changes.
 */
export function CLIHealthBanner() {
  const [terminalProvider, setTerminalProvider] = useState<'CLAUDE' | null>(null);
  const { refresh } = useCLIHealthRefresh();
  const [dismissedFingerprint, setDismissedFingerprint] = useState(() =>
    readDismissedCLIHealthWarningFingerprint()
  );
  // A passive warning: with no health result (loading or failed) there is nothing to warn about.
  const { data: health, refetch, isRefetching } = useCLIHealth();

  const checkClaudeProfiles =
    health?.claude.isInstalled === true && health.claude.isAuthenticated === false;
  const { data: claudeAccounts, isPending: claudeProfilesPending } = useClaudeAccounts({
    enabled: checkClaudeProfiles,
  });
  const waitingForClaudeProfiles = checkClaudeProfiles && claudeProfilesPending;
  const hasClaudeProfile = claudeAccounts?.some(
    (account) => account.authenticated && account.enabled
  );
  const issues = health ? collectIssues(health, waitingForClaudeProfiles || hasClaudeProfile) : [];
  const warningFingerprint = issues.length > 0 ? getCLIHealthWarningFingerprint(issues) : null;

  useEffect(() => {
    if (health && issues.length === 0 && !waitingForClaudeProfiles) {
      forgetDismissedCLIHealthWarning();
      if (dismissedFingerprint !== null) {
        setDismissedFingerprint(null);
      }
    }
  }, [dismissedFingerprint, health, issues.length, waitingForClaudeProfiles]);

  if (!health) {
    return null;
  }

  if (
    !warningFingerprint ||
    dismissedFingerprint === warningFingerprint ||
    isCLIHealthWarningDismissed(warningFingerprint)
  ) {
    return null;
  }

  return (
    <>
      {terminalProvider && (
        <ErrorBoundary
          variant="compact"
          title="Couldn't open the sign-in terminal"
          className="h-auto border-b py-2"
        >
          <Suspense fallback={null}>
            <SetupTerminalModal
              open
              initialProvider={terminalProvider}
              onClose={() => {
                setTerminalProvider(null);
                void refresh();
              }}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      <CLIHealthBannerContent
        onSignIn={setTerminalProvider}
        issues={issues}
        isRefetching={isRefetching}
        onRecheck={() => {
          runInBackground(refetch({ throwOnError: true }), "Couldn't check provider status.");
        }}
        onDismiss={() => {
          rememberDismissedCLIHealthWarning(warningFingerprint);
          setDismissedFingerprint(warningFingerprint);
        }}
      />
    </>
  );
}
