import { ClockCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ClockCounterClockwise';
import { useEffect, useRef, useState } from 'react';
import { IconButton } from '@/client/components/icon-button';
import { StatusCallout } from '@/client/components/status-callout';
import { Timestamp } from '@/client/components/timestamp';
import { trpc } from '@/client/data/trpc';
import { useClaudeAccounts } from '@/client/features/claude-accounts';
import { useCodexAccounts } from '@/client/features/codex-accounts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { ChatProvider } from '@/shared/chat-capabilities';
import { ProviderHistoryPreview } from './provider-history-preview';

type ProviderHistoryRow = {
  sessionId: string;
  title: string | null;
  updatedAt: string | null;
  cursor?: string;
};

type ProviderHistoryListProps = {
  rows: ProviderHistoryRow[];
  unsupported?: boolean;
  loading?: boolean;
  listError?: string;
  openError?: string;
  openingId?: string;
  hasNextPage?: boolean;
  loadingNextPage?: boolean;
  onLoadMore: () => void;
  onRetry: () => void;
  onOpen: (row: ProviderHistoryRow) => void;
  onPreview: (row: ProviderHistoryRow) => void;
};

const PROVIDERS = [
  { value: 'CLAUDE', label: 'Claude Code' },
  { value: 'CODEX', label: 'Codex' },
] as const;
const ACCOUNT_QUERIES = {
  CLAUDE: { claude: true, codex: false },
  CODEX: { claude: false, codex: true },
};

export function ProviderHistoryList({
  rows,
  unsupported,
  loading,
  listError,
  openError,
  openingId,
  hasNextPage,
  loadingNextPage,
  onLoadMore,
  onRetry,
  onOpen,
  onPreview,
}: ProviderHistoryListProps) {
  return (
    <div className="min-h-0 space-y-2">
      {unsupported && (
        <p className="text-sm text-muted-foreground">
          This provider cannot list saved conversations.
        </p>
      )}
      {loading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading conversations…
        </p>
      )}
      {listError && (
        <StatusCallout
          tone="danger"
          role="alert"
          action={
            <Button size="sm" variant="outline" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          {listError}
        </StatusCallout>
      )}
      {!unsupported && !loading && !listError && rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {hasNextPage
            ? 'No matching conversations on this page.'
            : 'No conversations found for this worktree and account.'}
        </p>
      )}
      {openError && (
        <StatusCallout tone="danger" role="alert">
          {openError}
        </StatusCallout>
      )}
      {rows.length > 0 && (
        <ul className="max-h-[min(50vh,28rem)] overflow-y-auto divide-y rounded-md border">
          {rows.map((row) => (
            <li key={row.sessionId} className="flex items-center gap-1 pr-2">
              <Button
                className="h-auto min-w-0 flex-1 flex-wrap justify-between gap-x-3 gap-y-1 rounded-none px-3 py-2 text-left"
                variant="ghost"
                disabled={openingId !== undefined}
                pending={openingId === row.sessionId}
                pendingLabel="Opening conversation"
                onClick={() => onOpen(row)}
              >
                <span className="min-w-0 truncate">{row.title ?? 'Untitled conversation'}</span>
                {row.updatedAt && (
                  <Timestamp
                    className="shrink-0 text-xs text-muted-foreground"
                    value={row.updatedAt}
                    format="datetime"
                  />
                )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Preview ${row.title ?? 'untitled conversation'}`}
                disabled={openingId !== undefined}
                onClick={() => onPreview(row)}
              >
                Preview
              </Button>
            </li>
          ))}
        </ul>
      )}
      {hasNextPage && !listError && (
        <Button
          size="sm"
          variant="outline"
          disabled={loadingNextPage || openingId !== undefined}
          onClick={onLoadMore}
        >
          {loadingNextPage ? 'Loading…' : 'Load more'}
        </Button>
      )}
    </div>
  );
}

function ProviderHistoryDialog({
  workspaceId,
  defaultProvider,
  onOpened,
}: {
  workspaceId: string;
  defaultProvider: ChatProvider;
  onOpened: (id: string) => void;
}) {
  const [provider, setProvider] = useState(defaultProvider);
  const [accountId, setAccountId] = useState<string | undefined>();
  const [preview, setPreview] = useState<ProviderHistoryRow>();
  const enabledAccounts = ACCOUNT_QUERIES[provider];
  const accounts = {
    CODEX: useCodexAccounts({ enabled: enabledAccounts.codex }).data,
    CLAUDE: useClaudeAccounts({ enabled: enabledAccounts.claude }).data,
  }[provider];
  const utils = trpc.useUtils();
  const scope = { workspaceId, provider, accountId };
  const query = trpc.session.listProviderHistory.useInfiniteQuery(scope, {
    getNextPageParam: (page, _pages, _cursor, cursors) => {
      const next = page.nextCursor;
      return next && !cursors.includes(next) ? next : undefined;
    },
  });
  const openConversation = trpc.session.openProviderHistorySession.useMutation({
    onSuccess: async ({ id }) => {
      await utils.session.listSessions.invalidate({ workspaceId });
      onOpened(id);
    },
  });
  const openRow = (row: ProviderHistoryRow) => {
    openConversation.mutate({ ...scope, providerSessionId: row.sessionId, cursor: row.cursor });
  };
  const rows = new Map<string, ProviderHistoryRow>();
  query.data?.pages.forEach((page, index) => {
    for (const session of page.sessions) {
      if (!rows.has(session.sessionId)) {
        rows.set(session.sessionId, {
          ...session,
          cursor: query.data?.pageParams[index] ?? undefined,
        });
      }
    }
  });
  const retry = () => {
    if (query.isFetchNextPageError) {
      void query.fetchNextPage();
    } else {
      void query.refetch();
    }
  };
  if (preview) {
    return (
      <ProviderHistoryPreview
        selection={{ ...scope, cursor: preview.cursor, providerSessionId: preview.sessionId }}
        title={preview.title ?? 'Untitled conversation'}
        opening={openConversation.isPending}
        openError={openConversation.error?.message}
        onOpen={() => openRow(preview)}
        onBack={() => {
          setPreview(undefined);
          openConversation.reset();
        }}
      />
    );
  }

  const selectClass = 'h-8 rounded-md border border-input bg-background px-2 text-sm';
  return (
    <>
      <DialogHeader>
        <DialogTitle>Open existing conversation</DialogTitle>
        <DialogDescription>Continue a saved conversation from this worktree.</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-2">
        <label className="grid gap-1 text-sm">
          Provider
          <select
            className={selectClass}
            value={provider}
            disabled={openConversation.isPending}
            onChange={(event) => {
              const next = PROVIDERS.find((option) => option.value === event.target.value);
              if (next) {
                setProvider(next.value);
              }
              setAccountId(undefined);
              openConversation.reset();
            }}
          >
            {PROVIDERS.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          Account
          <select
            className={selectClass}
            value={accountId ?? ''}
            disabled={openConversation.isPending}
            onChange={(event) => {
              setAccountId(event.target.value || undefined);
              openConversation.reset();
            }}
          >
            <option value="">Native account</option>
            {accounts
              ?.filter((account) => account.kind !== 'NATIVE_DEFAULT')
              .map((account) => (
                <option key={account.id} value={account.id} disabled={!account.authenticated}>
                  {account.label}
                </option>
              ))}
          </select>
        </label>
      </div>
      <ProviderHistoryList
        rows={[...rows.values()]}
        unsupported={query.data?.pages[0]?.supported === false}
        loading={query.isPending}
        listError={query.error?.message}
        openError={openConversation.error?.message}
        openingId={
          openConversation.isPending ? openConversation.variables?.providerSessionId : undefined
        }
        hasNextPage={query.hasNextPage}
        loadingNextPage={query.isFetchingNextPage}
        onLoadMore={() => void query.fetchNextPage()}
        onRetry={retry}
        onOpen={openRow}
        onPreview={(row) => {
          openConversation.reset();
          setPreview(row);
        }}
      />
    </>
  );
}

export function ProviderHistoryAction({
  workspaceId,
  defaultProvider,
  onOpened,
}: {
  workspaceId: string;
  defaultProvider?: ChatProvider;
  onOpened: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <IconButton
          size="icon-xs"
          label="Open existing conversation"
          className="shrink-0 text-muted-foreground"
        >
          <ClockCounterClockwiseIcon />
        </IconButton>
      </DialogTrigger>
      <DialogContent>
        <ProviderHistoryDialog
          workspaceId={workspaceId}
          defaultProvider={defaultProvider ?? 'CLAUDE'}
          onOpened={(id) => {
            if (mounted.current) {
              setOpen(false);
              onOpened(id);
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
