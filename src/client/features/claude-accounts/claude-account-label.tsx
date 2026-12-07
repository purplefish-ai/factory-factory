import { UserCircleIcon } from '@phosphor-icons/react/dist/csr/UserCircle';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { useClaudeAccounts } from './use-claude-accounts';

export function ClaudeAccountLabel({ accountId }: { accountId?: string | null }) {
  return accountId ? <SavedClaudeAccountLabel accountId={accountId} /> : null;
}

function SavedClaudeAccountLabel({ accountId }: { accountId: string }) {
  const accounts = useClaudeAccounts();
  const label =
    accounts.data?.find((account) => account.id === accountId)?.label ??
    (accountId === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID ? 'Native default' : 'Saved Claude profile');
  return (
    <span
      className="mx-1 inline-flex max-w-28 items-center gap-1 text-xs text-muted-foreground"
      title={`Claude account: ${label}`}
    >
      <UserCircleIcon className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">{label}</span>
    </span>
  );
}
