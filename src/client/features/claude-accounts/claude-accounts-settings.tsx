import { trpc } from '@/client/data/trpc';
import { ClaudeAccountsView } from './claude-accounts-view';
import { useClaudeAccounts } from './use-claude-accounts';

export function ClaudeAccountsSettings() {
  const utils = trpc.useUtils();
  const accounts = useClaudeAccounts();
  const invalidate = async () => {
    await Promise.all([
      utils.claudeAccounts.list.invalidate(),
      utils.session.getProviderUsage.invalidate({ provider: 'CLAUDE' }),
      utils.session.getLaunchOptions.invalidate({ provider: 'CLAUDE' }),
      utils.userSettings.getProviderOptions.invalidate(),
    ]);
  };
  const options = { meta: { errorToast: false as const }, onSuccess: invalidate };
  const register = trpc.claudeAccounts.register.useMutation(options);
  const update = trpc.claudeAccounts.update.useMutation(options);
  const refresh = trpc.claudeAccounts.refresh.useMutation(options);

  return (
    <ClaudeAccountsView
      accounts={accounts.data}
      loading={accounts.isPending && !accounts.error}
      error={accounts.error?.message}
      mutationError={update.error?.message ?? refresh.error?.message}
      editorError={register.error?.message ?? update.error?.message}
      refreshingId={refresh.isPending ? refresh.variables?.id : undefined}
      busy={register.isPending || update.isPending || refresh.isPending}
      onEditorOpen={() => {
        register.reset();
        update.reset();
      }}
      onRegister={async (profile) => {
        register.reset();
        update.reset();
        refresh.reset();
        try {
          await register.mutateAsync(profile);
          return true;
        } catch {
          return false;
        }
      }}
      onUpdate={async (profile) => {
        register.reset();
        refresh.reset();
        try {
          await update.mutateAsync(profile);
          return true;
        } catch {
          return false;
        }
      }}
      onRefresh={(id) => {
        update.reset();
        refresh.mutate({ id });
      }}
      onRetry={() => void accounts.refetch()}
    />
  );
}
