import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { useClaudeAccounts } from '@/client/features/claude-accounts';
import { useCodexAccounts } from '@/client/features/codex-accounts';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ChatProvider } from '@/shared/chat-capabilities';

export interface SessionAccountChoice {
  claudeAccountId?: string;
  codexAccountId?: string;
}

interface ActionProps {
  onCreate: (accountId?: string) => void;
  size?: 'icon-xs' | 'icon-compact';
  disabled?: boolean;
  /** A new session is being created: the button shows a spinner. */
  pending?: boolean;
}

interface ActionViewProps extends ActionProps {
  provider?: ChatProvider;
  accounts?: readonly { id: string; label: string; authenticated: boolean }[];
}

export function NewSessionAccountActionView({
  accounts,
  provider,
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
        <DropdownMenuLabel>New {provider === 'CLAUDE' ? 'Claude' : 'Codex'} chat</DropdownMenuLabel>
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
  const accounts = useCodexAccounts();
  return <NewSessionAccountActionView {...props} provider="CODEX" accounts={accounts.data} />;
}
function ClaudeNewSessionAction(props: ActionProps) {
  const accounts = useClaudeAccounts();
  return <NewSessionAccountActionView {...props} provider="CLAUDE" accounts={accounts.data} />;
}

export function NewSessionAccountAction({
  provider,
  onCreate,
  ...props
}: Omit<ActionProps, 'onCreate'> & {
  provider?: ChatProvider;
  onCreate: (account?: SessionAccountChoice) => void;
}) {
  if (provider === 'CODEX') {
    return (
      <CodexNewSessionAction
        {...props}
        onCreate={(id) => onCreate(id ? { codexAccountId: id } : undefined)}
      />
    );
  }
  if (provider === 'CLAUDE') {
    return (
      <ClaudeNewSessionAction
        {...props}
        onCreate={(id) => onCreate(id ? { claudeAccountId: id } : undefined)}
      />
    );
  }
  return <NewSessionAccountActionView {...props} onCreate={() => onCreate(undefined)} />;
}
