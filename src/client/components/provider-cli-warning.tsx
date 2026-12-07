import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise';
import { StatusCallout } from '@/client/components/status-callout';
import { useCLIHealth } from '@/client/data/cli-health-queries';
import { trpc } from '@/client/data/trpc';
import { useClaudeAccounts } from '@/client/features/claude-accounts';
import { useCodexAccounts } from '@/client/features/codex-accounts';
import { runInBackground } from '@/client/lib/background-task';
import { Button } from '@/components/ui/button';
import type { CodexAccountSummary } from '@/shared/codex-accounts';

function getWarning(
  provider: 'CLAUDE' | 'CODEX',
  health: {
    claude: {
      isInstalled: boolean;
      isAuthenticated?: boolean;
      version?: string;
      latestVersion?: string;
      isOutdated?: boolean;
    };
    codex: {
      error?: string;
      isInstalled: boolean;
      isAuthenticated?: boolean;
      version?: string;
      latestVersion?: string;
      isOutdated?: boolean;
    };
  },
  hasUsableAccount: boolean
): {
  title: string;
  description: string;
} | null {
  if (provider === 'CLAUDE') {
    if (!health.claude.isInstalled) {
      return {
        title: 'Claude runtime is unavailable',
        description: 'Update or reinstall Factory Factory to restore its bundled Claude runtime.',
      };
    }
    if (health.claude.isAuthenticated === false && !hasUsableAccount) {
      return {
        title: 'Claude is not authenticated',
        description:
          'Open the setup terminal in Settings and choose Sign in to Claude. If ff is installed, run "ff claude auth login".',
      };
    }
    return null;
  }

  if (!health.codex.isInstalled) {
    return {
      title: 'Codex runtime is unavailable',
      description:
        health.codex.error ??
        'Update or reinstall Factory Factory to restore its bundled Codex runtime.',
    };
  }
  if (health.codex.isAuthenticated === false && !hasUsableAccount) {
    return {
      title: 'Codex is not authenticated',
      description:
        'Open the setup terminal in Settings and choose Sign in to Codex. If ff is installed, run "ff codex login".',
    };
  }
  return null;
}

function getAccountWarning(
  provider: 'CLAUDE' | 'CODEX',
  account?: Pick<CodexAccountSummary, 'kind' | 'authenticated'>
): ReturnType<typeof getWarning> {
  if (provider !== 'CODEX' || account?.authenticated !== false) {
    return null;
  }
  return {
    title: 'Codex account is not authenticated',
    description:
      account.kind === 'MANAGED'
        ? 'Sign in to this account from Settings.'
        : 'Open the setup terminal in Settings and choose Sign in to Codex. If ff is installed, run "ff codex login".',
  };
}

/**
 * Inline warning shown below a provider select when the selected provider's CLI
 * is not installed or not authenticated.
 * Reads the CLI health check the app banner shares (`useCLIHealth`).
 */
export function ProviderCliWarning({
  provider,
  codexAccountId,
  allowManagedClaude = false,
}: {
  provider: 'CLAUDE' | 'CODEX';
  codexAccountId?: string;
  allowManagedClaude?: boolean;
}) {
  const utils = trpc.useUtils();
  const { data: health, isRefetching } = useCLIHealth();

  const { data: accounts } = useCodexAccounts({
    enabled: provider === 'CODEX' && (!!codexAccountId || health?.codex.isAuthenticated === false),
  });
  const { data: claudeAccounts } = useClaudeAccounts({
    enabled:
      provider === 'CLAUDE' && allowManagedClaude && health?.claude.isAuthenticated === false,
  });
  const hasUsableClaudeAccount =
    allowManagedClaude &&
    claudeAccounts?.some((account) => account.authenticated && account.enabled);
  const hasUsableCodexAccount =
    accounts?.some(
      (account) =>
        account.authenticated && (codexAccountId ? account.id === codexAccountId : account.enabled)
    ) ?? false;
  if (!health) {
    return null;
  }

  const selectedAccount = codexAccountId
    ? accounts?.find((account) => account.id === codexAccountId)
    : undefined;
  const warning =
    getWarning(
      provider,
      health,
      provider === 'CLAUDE'
        ? Boolean(hasUsableClaudeAccount)
        : hasUsableCodexAccount || !!selectedAccount
    ) ?? getAccountWarning(provider, selectedAccount);

  if (!warning) {
    return null;
  }

  return (
    <StatusCallout
      tone="warning"
      title={warning.title}
      action={
        <Button
          variant="ghost"
          size="icon-compact"
          className="text-warning hover:bg-warning/10 hover:text-warning"
          onClick={() => {
            runInBackground(
              utils.admin.checkCLIHealth.invalidate(),
              "Couldn't check provider status."
            );
          }}
          pending={isRefetching}
        >
          <ArrowsClockwiseIcon />
          <span className="sr-only">Recheck</span>
        </Button>
      }
    >
      {warning.description}
    </StatusCallout>
  );
}
