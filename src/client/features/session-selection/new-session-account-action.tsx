import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { QUERY_RETRY } from '@/client/lib/query-options';
import { trpc } from '@/client/lib/trpc';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { CodexAccountSummary } from '@/shared/codex-accounts';

interface ActionProps {
  onCreate: (codexAccountId?: string) => void;
  size?: 'icon-xs' | 'icon-compact';
  disabled?: boolean;
  /** A new session is being created: the button shows a spinner. */
  pending?: boolean;
}
interface ActionViewProps extends ActionProps {
  accounts?: readonly Pick<CodexAccountSummary, 'id' | 'label' | 'authenticated'>[];
}
export function NewSessionAccountActionView({
  accounts,
  onCreate,
  size = 'icon-compact',
  disabled,
  pending = false,
}: ActionViewProps) {
  const multiple = accounts && accounts.length > 1;
  const button = (
    <Button
      variant="ghost"
      size={size}
      className="shrink-0 text-muted-foreground"
      aria-label="New session"
      disabled={disabled}
      pending={pending}
      pendingLabel="Creating session"
      onClick={multiple ? undefined : () => onCreate(undefined)}
    >
      <PlusIcon />
    </Button>
  );
  if (!multiple) {
    return button;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel>New Codex chat</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onCreate(undefined)}>Auto</DropdownMenuItem>
        {accounts.map((account) => (
          <DropdownMenuItem
            key={account.id}
            disabled={!account.authenticated}
            onSelect={() => onCreate(account.id)}
          >
            {account.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
function CodexNewSessionAction(props: ActionProps) {
  const accounts = trpc.codexAccounts.list.useQuery(undefined, {
    staleTime: 30_000,
    retry: QUERY_RETRY.costlyRead,
  });
  return <NewSessionAccountActionView {...props} accounts={accounts.data} />;
}
export function NewSessionAccountAction({
  provider,
  ...props
}: ActionProps & { provider?: 'CLAUDE' | 'CODEX' }) {
  return provider === 'CODEX' ? (
    <CodexNewSessionAction {...props} />
  ) : (
    <NewSessionAccountActionView {...props} />
  );
}
