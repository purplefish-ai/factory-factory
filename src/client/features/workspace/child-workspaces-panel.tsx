import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { TreeStructureIcon } from '@phosphor-icons/react/dist/csr/TreeStructure';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { EmptyState } from '@/client/components/empty-state';
import { IconButton } from '@/client/components/icon-button';
import { Loading } from '@/client/components/loading';
import { PanelHeader } from '@/client/components/panel-header';
import { QueryErrorState } from '@/client/components/query-error-state';
import { StatusIcon } from '@/client/components/status-indicators';
import { useProjects } from '@/client/data/project-queries';
import { trpc } from '@/client/data/trpc';
import type { StatusTone } from '@/client/lib/status-tones';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { ChildReviewRows } from './child-review-rows';
import { summarizeReviews } from './child-review-status';
import { ReviewChildrenButton } from './review-children-button';
import { useChildWorkspaces } from './use-child-workspaces';

// =============================================================================
// New Child Workspace Dialog
// =============================================================================

interface NewChildWorkspaceDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  parentWorkspaceId: string;
}

function NewChildWorkspaceDialog({
  open,
  onOpenChange,
  parentWorkspaceId,
}: NewChildWorkspaceDialogProps) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [projectId, setProjectId] = useState('');
  const [initialPrompt, setInitialPrompt] = useState('');
  const [reportBackOn, setReportBackOn] = useState('');

  const { projects } = useProjects();
  const utils = trpc.useUtils();

  const createChild = trpc.workspace.createChild.useMutation({
    onSuccess: () => {
      void utils.workspace.listChildren.invalidate({ parentWorkspaceId });
      onOpenChange(false);
      // Reset form
      setName('');
      setDescription('');
      setProjectId('');
      setInitialPrompt('');
      setReportBackOn('');
    },
    onError: (error) => {
      toast.error(`Couldn't create child workspace. ${error.message}`);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!(name.trim() && projectId)) {
      return;
    }
    createChild.mutate({
      parentWorkspaceId,
      projectId,
      name: name.trim(),
      description: description.trim() || undefined,
      initialPrompt: initialPrompt.trim() || undefined,
      reportBackOn: reportBackOn.trim() || undefined,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New child workspace</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="child-project">Project</Label>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger id="child-project">
                <SelectValue placeholder="Select a project…" />
              </SelectTrigger>
              <SelectContent>
                {projects?.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="child-name">Name</Label>
            <Input
              id="child-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Implement auth module"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="child-description">Description (optional)</Label>
            <Input
              id="child-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Brief description"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="child-prompt">Initial prompt (optional)</Label>
            <Textarea
              id="child-prompt"
              value={initialPrompt}
              onChange={(e) => setInitialPrompt(e.target.value)}
              placeholder="Starting task for the child workspace…"
              rows={3}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="child-report-back">Report back when (optional)</Label>
            <Input
              id="child-report-back"
              value={reportBackOn}
              onChange={(e) => setReportBackOn(e.target.value)}
              placeholder="e.g. when a PR is opened"
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!(name.trim() && projectId) || createChild.isPending}>
              {createChild.isPending ? 'Creating…' : 'Create'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// Child Workspaces Panel
// =============================================================================

function statusTone(status: string): StatusTone {
  switch (status) {
    case 'READY':
      return 'success';
    case 'NEW':
    case 'PROVISIONING':
      return 'working';
    case 'FAILED':
      return 'danger';
    case 'ARCHIVED':
    case 'ARCHIVING':
      return 'neutral';
    default:
      return 'info';
  }
}

interface ChildWorkspacesPanelProps {
  workspaceId: string;
  embedded?: boolean;
}

export function ChildWorkspacesPanel({ workspaceId, embedded = false }: ChildWorkspacesPanelProps) {
  const [dialogOpen, setDialogOpen] = useState(false);

  const { data: children, isLoading, error, refetch, isFetching } = useChildWorkspaces(workspaceId);

  return (
    <div className={cn('flex min-h-0 flex-col', !embedded && 'h-full overflow-hidden')}>
      <PanelHeader
        icon={<TreeStructureIcon />}
        title="Child workspaces"
        meta={
          children &&
          children.length > 0 && (
            <>
              <Badge variant="secondary" size="count">
                {children.length}
              </Badge>
              {summarizeReviews(children) && (
                <span className="text-2xs text-muted-foreground">{summarizeReviews(children)}</span>
              )}
            </>
          )
        }
        actions={
          <>
            {children && (
              <ReviewChildrenButton parentWorkspaceId={workspaceId} childWorkspaces={children} />
            )}
            <IconButton
              label="New child workspace"
              size="icon-xs"
              onClick={() => setDialogOpen(true)}
            >
              <PlusIcon />
            </IconButton>
          </>
        }
      />

      {/* Content */}
      <div className={cn(!embedded && 'flex-1 overflow-y-auto')}>
        {error && !children && (
          <QueryErrorState
            title="Couldn't load child workspaces"
            error={error}
            onRetry={() => {
              void refetch();
            }}
            isRetrying={isFetching}
          />
        )}
        {!(children || error) && (
          <Loading
            size="compact"
            message="Loading child workspaces…"
            className={embedded ? 'py-8' : undefined}
          />
        )}
        {!isLoading && children?.length === 0 && (
          <EmptyState
            size="compact"
            icon={TreeStructureIcon}
            title="No child workspaces yet"
            action={
              <Button variant="outline" size="sm" onClick={() => setDialogOpen(true)}>
                <PlusIcon aria-hidden="true" />
                New child workspace
              </Button>
            }
            className={embedded ? 'py-8' : 'h-full'}
          />
        )}
        {children && children.length > 0 && (
          <ul className="divide-y divide-border/50">
            {children.map((child) => (
              <li key={child.id}>
                <Link
                  to={`/projects/${child.projectSlug}/workspaces/${child.id}`}
                  className="flex items-start gap-3 px-3 py-2.5 hover:bg-muted/50 transition-colors group"
                >
                  <span
                    className="mt-0.5"
                    role="img"
                    aria-label={child.status.toLowerCase().replaceAll('_', ' ')}
                  >
                    <StatusIcon tone={statusTone(child.status)} />
                  </span>
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <p className="text-sm font-medium truncate">{child.name}</p>
                    <p className="text-2xs text-muted-foreground truncate">
                      {child.projectName}
                      {child.kanbanColumn && (
                        <>
                          {' '}
                          &middot;{' '}
                          <span className="capitalize">
                            {child.kanbanColumn.toLowerCase().replace('_', ' ')}
                          </span>
                        </>
                      )}
                    </p>
                    <ChildReviewRows child={child} />
                  </div>
                  <ArrowSquareOutIcon className="size-3.5 text-muted-foreground/50 group-hover:text-muted-foreground shrink-0 mt-0.5" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <NewChildWorkspaceDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        parentWorkspaceId={workspaceId}
      />
    </div>
  );
}
