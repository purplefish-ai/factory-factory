import { ArchiveIcon } from '@phosphor-icons/react/dist/csr/Archive';
import { BriefcaseIcon } from '@phosphor-icons/react/dist/csr/Briefcase';
import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { useAppHeader } from '@/client/components/app-header-context';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { EmptyState } from '@/client/components/empty-state';
import { IconButton } from '@/client/components/icon-button';
import { Loading } from '@/client/components/loading';
import { PageShell } from '@/client/components/page-shell';
import { QueryErrorState } from '@/client/components/query-error-state';
import { useProjectList } from '@/client/data/project-queries';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { ProjectSettingsDialog } from '@/client/features/project/project-settings-dialog';
import { runInBackground } from '@/client/lib/background-task';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useIsMobile } from '@/hooks/use-mobile';

/** The built-in project: no repository path to show, settings to edit or archive action. */
function ChiefOfStaffRepoBadge() {
  return (
    <Badge variant="secondary" className="max-w-full truncate text-xs">
      Built in · private repository
    </Badge>
  );
}

function ProjectName({ name, isChiefOfStaff }: { name: string; isChiefOfStaff: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {isChiefOfStaff ? <BriefcaseIcon aria-hidden className="size-4 shrink-0" /> : null}
      {name}
    </span>
  );
}

function ProjectActions({
  projectId,
  projectName,
  startupScriptCommand,
  startupScriptPath,
  archivePending,
  onArchive,
  isChiefOfStaff,
}: {
  projectId: string;
  projectName: string;
  startupScriptCommand: string | null;
  startupScriptPath: string | null;
  archivePending: boolean;
  onArchive: () => void;
  isChiefOfStaff: boolean;
}) {
  if (isChiefOfStaff) {
    return null;
  }
  return (
    <div className="flex items-center gap-1">
      <ProjectSettingsDialog
        projectId={projectId}
        projectName={projectName}
        currentStartupScriptCommand={startupScriptCommand}
        currentStartupScriptPath={startupScriptPath}
      />
      <IconButton
        label={`Archive ${projectName}`}
        tooltip="Archive"
        onClick={onArchive}
        pending={archivePending}
        className="hover:bg-destructive/10 hover:text-destructive"
      >
        <ArchiveIcon />
      </IconButton>
    </div>
  );
}

export default function ProjectsListPage() {
  useAppHeader({ title: 'Projects' });

  const [archiveDialogOpen, setArchiveDialogOpen] = useState(false);
  const [projectToArchive, setProjectToArchive] = useState<string | null>(null);
  const isMobile = useIsMobile();

  const {
    data: projects,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useProjectList({ isArchived: false }, { refetchInterval: POLL_INTERVAL_MS.activity });

  const archiveMutation = trpc.project.archive.useMutation({
    onSuccess: () => {
      setArchiveDialogOpen(false);
      runInBackground(refetch({ throwOnError: true }));
    },
    onError: (error) => {
      toast.error(error.message || "Couldn't archive project.");
    },
  });

  // One dialog archives one project at a time; only that row shows pending.
  const isArchivingProject = (projectId: string) =>
    archiveMutation.isPending && archiveMutation.variables?.id === projectId;

  if (isLoading) {
    return <Loading message="Loading projects…" />;
  }

  return (
    <PageShell
      title="Projects"
      hideTitle
      description="Manage your repositories"
      actions={
        <Button asChild size={isMobile ? 'sm' : 'default'}>
          <Link to="/projects/new">
            <PlusIcon />
            New Project
          </Link>
        </Button>
      }
    >
      {/* Project List */}
      <div className="bg-card rounded-lg shadow-sm overflow-hidden border">
        {error && !projects ? (
          <QueryErrorState
            title="Couldn't load projects"
            error={error}
            onRetry={() => {
              void refetch();
            }}
            isRetrying={isFetching}
          />
        ) : !projects || projects.length === 0 ? (
          <EmptyState
            icon={FolderIcon}
            title="No projects yet"
            description="Add a repository to start creating workspaces."
            action={
              <Button asChild variant="outline" size="sm">
                <Link to="/projects/new">
                  <PlusIcon aria-hidden="true" />
                  Create your first project
                </Link>
              </Button>
            }
            className="p-8"
          />
        ) : isMobile ? (
          <div className="space-y-2 p-2">
            {projects.map((project) => (
              <div key={project.id} className="rounded-md border bg-background p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <Link
                      to={`/projects/${project.slug}/workspaces`}
                      className="block min-w-0 rounded-sm focus-ring focus-visible:ring-offset-2"
                    >
                      <div className="font-medium text-foreground truncate hover:text-primary">
                        <ProjectName
                          name={project.name}
                          isChiefOfStaff={isChiefOfStaffKind(project.kind)}
                        />
                      </div>
                      <div className="text-sm text-muted-foreground truncate">{project.slug}</div>
                    </Link>
                    {isChiefOfStaffKind(project.kind) ? (
                      <ChiefOfStaffRepoBadge />
                    ) : (
                      <Badge variant="secondary" className="max-w-full truncate font-mono text-xs">
                        {project.repoPath}
                      </Badge>
                    )}
                  </div>
                  <ProjectActions
                    projectId={project.id}
                    projectName={project.name}
                    startupScriptCommand={project.startupScriptCommand}
                    startupScriptPath={project.startupScriptPath}
                    isChiefOfStaff={isChiefOfStaffKind(project.kind)}
                    archivePending={isArchivingProject(project.id)}
                    onArchive={() => {
                      setProjectToArchive(project.id);
                      setArchiveDialogOpen(true);
                    }}
                  />
                </div>
                <div className="mt-2 flex items-center gap-3 text-xs text-muted-foreground">
                  {isChiefOfStaffKind(project.kind) ? null : (
                    <span className="truncate">Branch: {project.defaultBranch}</span>
                  )}
                  <span>
                    Workspaces:{' '}
                    {'_count' in project
                      ? (project._count as { workspaces: number }).workspaces
                      : '-'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Repository Path</TableHead>
                <TableHead>Default Branch</TableHead>
                <TableHead>Workspaces</TableHead>
                <TableHead className="w-[80px]" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.map((project) => (
                <TableRow key={project.id}>
                  <TableCell>
                    <div>
                      <div className="font-medium text-foreground">
                        <ProjectName
                          name={project.name}
                          isChiefOfStaff={isChiefOfStaffKind(project.kind)}
                        />
                      </div>
                      <div className="text-sm text-muted-foreground">{project.slug}</div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {isChiefOfStaffKind(project.kind) ? (
                      <ChiefOfStaffRepoBadge />
                    ) : (
                      <Badge variant="secondary" className="font-mono text-xs">
                        {project.repoPath}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {isChiefOfStaffKind(project.kind) ? '–' : project.defaultBranch}
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {'_count' in project
                      ? (project._count as { workspaces: number }).workspaces
                      : '-'}
                  </TableCell>
                  <TableCell>
                    <ProjectActions
                      projectId={project.id}
                      projectName={project.name}
                      startupScriptCommand={project.startupScriptCommand}
                      startupScriptPath={project.startupScriptPath}
                      isChiefOfStaff={isChiefOfStaffKind(project.kind)}
                      archivePending={isArchivingProject(project.id)}
                      onArchive={() => {
                        setProjectToArchive(project.id);
                        setArchiveDialogOpen(true);
                      }}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <ConfirmDialog
        open={archiveDialogOpen}
        onOpenChange={setArchiveDialogOpen}
        title="Archive project?"
        description="The project will be hidden from the project list. Its repository and workspaces are kept. There is no restore action in the app."
        confirmText="Archive"
        pendingText="Archiving…"
        variant="destructive"
        onConfirm={() => {
          if (projectToArchive) {
            archiveMutation.mutate({ id: projectToArchive });
          }
        }}
        isPending={archiveMutation.isPending}
      />
    </PageShell>
  );
}
