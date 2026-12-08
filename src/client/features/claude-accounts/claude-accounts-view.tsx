import { useId, useState } from 'react';
import { AccountPlanUsage } from '@/client/components/account-plan-usage';
import { Loading } from '@/client/components/loading';
import { SettingsSection } from '@/client/components/settings-section';
import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { ClaudeAccountSummary } from '@/shared/claude-accounts';

interface RegisterProfile {
  label: string;
  configDir: string;
}

interface UpdateProfile {
  id: string;
  label?: string;
  enabled?: boolean;
}

interface ClaudeAccountsViewProps {
  accounts?: readonly ClaudeAccountSummary[];
  loading?: boolean;
  error?: string;
  mutationError?: string;
  editorError?: string;
  busy?: boolean;
  refreshingId?: string;
  onEditorOpen?: () => void;
  onRegister: (profile: RegisterProfile) => Promise<boolean>;
  onUpdate: (profile: UpdateProfile) => Promise<boolean>;
  onRefresh: (id: string) => void;
  onRetry?: () => void;
}

type ProfileEditor = { type: 'add' } | { type: 'rename'; account: ClaudeAccountSummary };

export function ClaudeAccountsView({
  accounts,
  loading,
  error,
  mutationError,
  editorError,
  busy,
  refreshingId,
  onEditorOpen,
  onRegister,
  onUpdate,
  onRefresh,
  onRetry,
}: ClaudeAccountsViewProps) {
  const [editor, setEditor] = useState<ProfileEditor | null>(null);
  const openEditor = (next: ProfileEditor) => {
    onEditorOpen?.();
    setEditor(next);
  };
  return (
    <>
      <SettingsSection
        title="Claude accounts"
        description="Choose a profile for a new chat or let Auto use an account with available quota."
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => openEditor({ type: 'add' })}
            disabled={!accounts || busy}
          >
            Add Claude profile
          </Button>
        }
      >
        {loading && <Loading size="compact" message="Loading accounts…" />}
        {error && (
          <StatusCallout tone="warning" role="alert">
            {error}{' '}
            {onRetry && (
              <Button size="xs" variant="outline" disabled={loading} onClick={onRetry}>
                Retry
              </Button>
            )}
          </StatusCallout>
        )}
        {!editor && mutationError && (
          <StatusCallout tone="warning" role="alert">
            {mutationError}
          </StatusCallout>
        )}
        {accounts?.map((account) => (
          <div key={account.id} className="space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{account.label}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {account.email ?? (account.authenticated ? 'Connected' : 'Sign in required')}
                </p>
                {account.email && !account.authenticated && (
                  <p className="text-xs text-muted-foreground">Sign in required</p>
                )}
                {account.kind === 'NATIVE_DEFAULT' && !account.authenticated && (
                  <p className="text-xs text-muted-foreground">
                    Run <code>ff claude auth login</code> in your terminal.
                  </p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {account.kind === 'MANAGED' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Rename ${account.label}`}
                    disabled={busy}
                    onClick={() => openEditor({ type: 'rename', account })}
                  >
                    Rename
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Refresh ${account.label}`}
                  disabled={busy}
                  pending={refreshingId === account.id}
                  onClick={() => onRefresh(account.id)}
                >
                  Refresh
                </Button>
              </div>
            </div>
            <AccountPlanUsage usage={account.usage} />
            {account.kind === 'MANAGED' && (
              <label className="flex items-center justify-between gap-2 text-xs">
                Use for Auto
                <Switch
                  aria-label={`Use ${account.label} for Auto`}
                  checked={account.enabled}
                  disabled={busy}
                  onCheckedChange={(enabled) => void onUpdate({ id: account.id, enabled })}
                />
              </label>
            )}
          </div>
        ))}
      </SettingsSection>
      {editor && (
        <ProfileDialog
          editor={editor}
          error={editorError}
          busy={busy}
          onClose={() => setEditor(null)}
          onSubmit={async (profile) => {
            const saved =
              editor.type === 'add'
                ? await onRegister(profile)
                : await onUpdate({ id: editor.account.id, label: profile.label });
            if (saved) {
              setEditor(null);
            }
          }}
        />
      )}
    </>
  );
}

function ProfileDialog({
  editor,
  error,
  busy,
  onClose,
  onSubmit,
}: {
  editor: ProfileEditor;
  error?: string;
  busy?: boolean;
  onClose: () => void;
  onSubmit: (profile: RegisterProfile) => Promise<void>;
}) {
  const [label, setLabel] = useState(editor.type === 'rename' ? editor.account.label : '');
  const [configDir, setConfigDir] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const labelId = useId();
  const directoryId = useId();
  const isAdding = editor.type === 'add';
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isAdding ? 'Add Claude profile' : 'Rename Claude profile'}</DialogTitle>
          <DialogDescription>
            {isAdding ? (
              <>
                Sign in with Claude Code using an absolute <code>CLAUDE_CONFIG_DIR</code>, then
                enter that directory below.
              </>
            ) : (
              'This name appears in account pickers and sessions.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && label.trim() && (!isAdding || configDir.trim())) {
              setSubmitted(true);
              void onSubmit({ label: label.trim(), configDir: configDir.trim() });
            }
          }}
        >
          {isAdding && (
            <p className="text-sm text-muted-foreground">
              For example, run{' '}
              <code className="break-words rounded-md bg-muted px-1">
                CLAUDE_CONFIG_DIR=/absolute/path claude auth login
              </code>{' '}
              in your terminal.
            </p>
          )}
          <div className="space-y-2">
            <Label htmlFor={labelId}>Profile name</Label>
            <Input
              id={labelId}
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              required
              disabled={busy}
            />
          </div>
          {isAdding && (
            <div className="space-y-2">
              <Label htmlFor={directoryId}>Config directory</Label>
              <Input
                id={directoryId}
                value={configDir}
                onChange={(event) => setConfigDir(event.target.value)}
                required
                disabled={busy}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
          )}
          {submitted && error && (
            <StatusCallout tone="warning" role="alert">
              {error}
            </StatusCallout>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button
              type="submit"
              pending={busy}
              disabled={!label.trim() || (isAdding && !configDir.trim())}
            >
              {isAdding ? 'Add profile' : 'Save name'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
