import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { GitPullRequestIcon } from '@phosphor-icons/react/dist/csr/GitPullRequest';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { type ReactElement, useState } from 'react';
import { CiStatusChip } from '@/client/components/ci-status-chip';
import { PrStateBadge } from '@/client/components/pr-state-badge';
import { useToggleRatcheting } from '@/client/hooks/use-toggle-ratcheting';
import { runInBackground } from '@/client/lib/background-task';
import { isWebUrl } from '@/client/lib/workspace-links';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import type { PRMonitoringProjection } from '@/shared/pr-monitoring';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { createPRMonitoringMenuProps } from './pr-monitoring-menu-actions';
import { PRMonitoringMenuItems, type PRMonitoringMenuProps } from './pr-monitoring-menu-items';
import { useWorkspacePrActions } from './use-workspace-pr-actions';
import { getPrCiState } from './workspace-pr-status';

export function WorkspacePrMenu({
  prs,
  onAdd,
  onRemove,
  onReview,
  isReviewing,
  pending = false,
  compact = false,
  monitoring,
  trigger,
}: {
  prs: readonly WorkspacePullRequest[];
  onAdd?: () => void;
  onRemove?: (prId: string) => void;
  onReview?: (prId: string) => void;
  /** Whether a review started from this menu is in flight for the PR. */
  isReviewing?: (prId: string) => boolean;
  /** Any PR action is in flight; the menu's actions wait for it. */
  pending?: boolean;
  compact?: boolean;
  monitoring?: PRMonitoringMenuProps;
  trigger?: ReactElement;
}) {
  const ordered = [...prs].sort(
    (a, b) =>
      Number(['MERGED', 'CLOSED'].includes(a.state)) -
        Number(['MERGED', 'CLOSED'].includes(b.state)) || a.url.localeCompare(b.url)
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button
            variant="ghost"
            size={compact ? 'xs' : 'compact'}
            aria-label={`PRs (${prs.length})`}
            className={compact ? 'px-0 text-2xs' : undefined}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
            onPointerUp={(event) => event.stopPropagation()}
          >
            <GitPullRequestIcon />
            <span>
              {prs.length === 1 && prs[0]?.number
                ? `#${prs[0].number}`
                : `PRs${prs.length > 0 ? ` ${prs.length}` : ''}`}
            </span>
            <CaretDownIcon />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        collisionPadding={8}
        className="w-80 max-w-[calc(100vw-1rem)]"
        onClick={(event) => event.stopPropagation()}
      >
        <DropdownMenuLabel className="shrink-0 text-xs text-muted-foreground">
          Pull requests
        </DropdownMenuLabel>
        {!ordered.length && <p className="px-2 py-3 text-xs text-muted-foreground">No PRs yet</p>}
        <div>
          {ordered.map((pr) => (
            <WorkspacePrMenuRow
              key={pr.id}
              pr={pr}
              pending={pending}
              reviewing={isReviewing?.(pr.id) ?? false}
              onReview={onReview}
              onRemove={onRemove}
            />
          ))}
        </div>
        {monitoring && (
          <>
            <DropdownMenuSeparator />
            <PRMonitoringMenuItems {...monitoring} />
          </>
        )}
        {onAdd && (
          <>
            {!monitoring && <DropdownMenuSeparator />}
            <DropdownMenuItem className="shrink-0" disabled={pending} onSelect={onAdd}>
              <PlusIcon />
              Add PR
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function WorkspacePrMenuRow({
  pr,
  pending,
  reviewing,
  onReview,
  onRemove,
}: {
  pr: WorkspacePullRequest;
  pending: boolean;
  reviewing: boolean;
  onReview?: (prId: string) => void;
  onRemove?: (prId: string) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2">
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-xs" title={pr.title ?? pr.url}>
            {pr.number ? `#${pr.number} · ` : ''}
            {pr.title ??
              (pr.state === 'NONE' ? 'Syncing' : pr.url.split('/').slice(3, 5).join('/'))}
          </span>
          <span className="truncate text-2xs text-muted-foreground">
            {pr.url.split('/').slice(3, 5).join('/')} {pr.headRefName && `· ${pr.headRefName}`}
          </span>
        </span>
        {/* The CI chip already shows merged and closed; every other state,
            including review outcomes, is shown here. */}
        <PrStateBadge
          prState={pr.state}
          size="sm"
          showAllStates={pr.state !== 'MERGED' && pr.state !== 'CLOSED'}
        />
        <CiStatusChip ciState={getPrCiState(pr)} prState={pr.state} size="sm" />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          collisionPadding={8}
          className="max-sm:data-[side=right]:-translate-x-full max-sm:data-[side=left]:translate-x-full"
        >
          {isWebUrl(pr.url) && (
            <DropdownMenuItem asChild>
              <a href={pr.url} target="_blank" rel="noopener noreferrer">
                Open on GitHub
              </a>
            </DropdownMenuItem>
          )}
          {onReview && (
            <DropdownMenuItem
              pending={reviewing}
              disabled={
                pending || pr.state === 'NONE' || pr.state === 'MERGED' || pr.state === 'CLOSED'
              }
              onSelect={() => onReview(pr.id)}
            >
              Run review
            </DropdownMenuItem>
          )}
          {onRemove && (
            <DropdownMenuItem disabled={pending} onSelect={() => onRemove(pr.id)}>
              Remove from workspace
            </DropdownMenuItem>
          )}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function ConnectedPRMonitoringMenu({
  workspaceId,
  projectId,
  prs,
  monitoring,
  compact,
  actions,
  onAdd,
  onRemove,
  onDiscardBlocked,
  trigger,
}: {
  workspaceId: string;
  projectId?: string;
  prs: readonly WorkspacePullRequest[];
  monitoring: PRMonitoringProjection;
  compact: boolean;
  actions: Omit<ReturnType<typeof useWorkspacePrActions>, 'review'> & {
    review?: (id: string) => void;
  };
  onAdd(): void;
  onRemove(id: string): void;
  onDiscardBlocked(): void;
  trigger?: ReactElement;
}) {
  const toggle = useToggleRatcheting(projectId);
  return (
    <>
      {toggle.recipientPicker}
      <WorkspacePrMenu
        trigger={trigger}
        prs={prs}
        compact={compact}
        pending={actions.pending}
        onAdd={onAdd}
        onRemove={onRemove}
        onReview={actions.review}
        isReviewing={actions.isReviewing}
        monitoring={createPRMonitoringMenuProps(workspaceId, monitoring, toggle, onDiscardBlocked)}
      />
    </>
  );
}

export function ConnectedWorkspacePrMenu({
  workspaceId,
  projectId,
  prs,
  readOnly = false,
  monitoring,
  reviewEnabled = true,
  compact = false,
  trigger,
}: {
  workspaceId: string;
  projectId?: string;
  prs: readonly WorkspacePullRequest[];
  readOnly?: boolean;
  monitoring?: PRMonitoringProjection;
  reviewEnabled?: boolean;
  compact?: boolean;
  trigger?: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const actions = useWorkspacePrActions(workspaceId, projectId, prs);
  const openAdd = () => {
    setUrl('');
    setError(null);
    setOpen(true);
  };
  return (
    <fieldset
      className="contents"
      aria-label="Pull request actions"
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      {monitoring && !readOnly ? (
        <ConnectedPRMonitoringMenu
          trigger={trigger}
          workspaceId={workspaceId}
          projectId={projectId}
          prs={prs}
          compact={compact}
          monitoring={monitoring}
          actions={{ ...actions, review: reviewEnabled ? actions.review : undefined }}
          onAdd={openAdd}
          onRemove={setRemoveId}
          onDiscardBlocked={() => setDiscardOpen(true)}
        />
      ) : (
        <WorkspacePrMenu
          trigger={trigger}
          prs={prs}
          compact={compact}
          pending={actions.pending}
          onAdd={readOnly ? undefined : openAdd}
          onRemove={readOnly ? undefined : setRemoveId}
          onReview={readOnly || !reviewEnabled ? undefined : actions.review}
          isReviewing={actions.isReviewing}
        />
      )}
      <ConfirmDialog
        open={removeId !== null}
        onOpenChange={(value) => {
          if (!value) {
            setRemoveId(null);
          }
        }}
        title="Remove PR from workspace?"
        description="The pull request stays on GitHub. This workspace will stop watching it. You can add it again."
        confirmText="Remove"
        pendingText="Removing…"
        isPending={actions.removing}
        onConfirm={() => {
          runInBackground(
            (async () => {
              if (removeId && (await actions.remove(removeId))) {
                setRemoveId(null);
              }
            })(),
            "Couldn't update pull request."
          );
        }}
      />
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard stuck PR update?"
        description="Its delivery record is inconsistent, so Factory Factory can't tell whether the agent received it. Discarding stops waiting on it without resending; the record is kept. Later PR changes will be delivered as usual."
        confirmText="Discard"
        pendingText="Discarding…"
        variant="destructive"
        isPending={actions.discarding}
        onConfirm={() => {
          runInBackground(
            (async () => {
              if (await actions.discardBlocked()) {
                setDiscardOpen(false);
              }
            })(),
            "Couldn't update PR monitoring."
          );
        }}
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add PR</DialogTitle>
            <DialogDescription>
              Link a GitHub PR to receive updates in this workspace.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              runInBackground(
                (async () => {
                  event.preventDefault();
                  setError(null);
                  const result = await actions.add(url.trim());
                  if (result.success) {
                    setOpen(false);
                    setUrl('');
                  } else {
                    setError(result.error);
                  }
                })(),
                "Couldn't update pull request."
              );
            }}
            className="space-y-3"
          >
            <Input
              aria-label="GitHub PR URL"
              type="url"
              required
              placeholder="https://github.com/owner/repo/pull/123"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              autoFocus
            />
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                pending={actions.adding}
                pendingLabel="Adding…"
                disabled={actions.pending || !url.trim()}
              >
                Add PR
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </fieldset>
  );
}
