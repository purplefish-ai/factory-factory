import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { HeaderLeftStartSlot, useAppHeader } from '@/client/components/app-header-context';
import { PageShell } from '@/client/components/page-shell';
import { ProjectSelectorDropdown } from '@/client/components/project-selector';
import { StatusCallout } from '@/client/components/status-callout';
import { invalidateProjectLists } from '@/client/data/project-cache';
import { trpc } from '@/client/data/trpc';
import { useCLIHealthRefresh } from '@/client/data/use-cli-health-refresh';
import { DataImportButton } from '@/client/features/data-import/data-import-button';
import { useProjectHeaderNavigation } from '@/client/features/navigation';
import { GithubUrlForm } from '@/client/features/project/github-url-form';
import { NewProjectForm } from '@/client/features/project/new-project-form';
import { OnboardingCliHealth } from '@/client/features/project/onboarding-cli-health';
import {
  ProjectRepoForm,
  type ProjectRepoFormProps,
} from '@/client/features/project/project-repo-form';
import { SetupTerminalModal } from '@/client/features/project/setup-terminal-modal';
import type { ScriptType } from '@/client/features/project/startup-script-form';
import { useNewProject } from '@/client/features/project/use-new-project';
import { useDebouncedValue } from '@/client/hooks/use-debounced-value';
import { Logo } from '@/client/layouts/app-shell/logo';
import { runInBackground } from '@/client/lib/background-task';
import { hasNoCodeProjects } from '@/client/lib/project-kind';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { parseGithubUrl } from '@/shared/github-url';

type ProjectSource = 'new' | 'local' | 'github';

export default function NewProjectPage() {
  const navigate = useNavigate();
  const [source, setSource] = useState<ProjectSource>('github');
  const {
    selectedProjectSlug,
    projects,
    projectsError,
    refetchProjects,
    handleProjectMenuOpen,
    handleProjectChange,
    handleCurrentProjectSelect,
  } = useProjectHeaderNavigation();

  // Local path state
  const [repoPath, setRepoPath] = useState('');
  const [error, setError] = useState('');
  const [startupScript, setStartupScript] = useState('');
  const [scriptType, setScriptType] = useState<ScriptType>('command');

  // GitHub URL state
  const [githubUrl, setGithubUrl] = useState('');
  const [githubError, setGithubError] = useState('');
  const [githubStartupScript, setGithubStartupScript] = useState('');
  const [githubScriptType, setGithubScriptType] = useState<ScriptType>('command');
  const [terminalOpen, setTerminalOpen] = useState(false);

  const parsedRepo = useMemo(() => {
    const trimmed = githubUrl.trim();
    if (!trimmed) {
      return null;
    }
    return parseGithubUrl(trimmed);
  }, [githubUrl]);

  // Check for factory-factory.json (local path)
  const debouncedRepoPath = useDebouncedValue(repoPath.trim(), 500);
  const { data: factoryConfig } = trpc.project.checkFactoryConfig.useQuery(
    { repoPath: debouncedRepoPath },
    { enabled: debouncedRepoPath.length > 0 }
  );

  // Check GitHub auth status
  const {
    data: authStatus,
    isLoading: isCheckingAuth,
    isFetching: isFetchingAuth,
    error: authError,
    refetch: refetchAuth,
  } = trpc.project.checkGithubAuth.useQuery(undefined, {
    // The New tab needs the signed-in user too, to offer creating a GitHub repository.
    enabled: source === 'github' || source === 'new',
  });

  const githubUser = authStatus?.authenticated ? (authStatus.user ?? null) : null;
  const newProject = useNewProject({ githubUser, isCheckingAuth });

  const hasExistingProjects = projects && !hasNoCodeProjects(projects);
  const selectedProject = projects?.find((project) => project.slug === selectedProjectSlug);
  const selectedProjectHref = selectedProject
    ? `/projects/${selectedProject.slug}/workspaces`
    : '/projects';

  useAppHeader({ title: hasExistingProjects ? '' : 'New Project' });

  const utils = trpc.useUtils();
  const { refresh: refreshCLIHealth } = useCLIHealthRefresh();

  // Local path creation
  const createProject = trpc.project.create.useMutation({
    onSuccess: (project) => {
      runInBackground(invalidateProjectLists(utils));
      void navigate(`/projects/${project.slug}`);
    },
    onError: (err) => setError(err.message),
  });

  // GitHub URL creation
  const createFromGithub = trpc.project.createFromGithub.useMutation({
    onSuccess: (project) => {
      runInBackground(invalidateProjectLists(utils));
      void navigate(`/projects/${project.slug}`);
    },
    onError: (err) => setGithubError(err.message),
  });

  const handleLocalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const trimmedRepoPath = repoPath.trim();
    if (!trimmedRepoPath) {
      setError('Repository path is required');
      return;
    }
    const trimmedScript = startupScript.trim();
    createProject.mutate({
      repoPath: trimmedRepoPath,
      startupScriptCommand: scriptType === 'command' && trimmedScript ? trimmedScript : undefined,
      startupScriptPath: scriptType === 'path' && trimmedScript ? trimmedScript : undefined,
    });
  };

  const handleGithubSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setGithubError('');
    if (!githubUrl.trim()) {
      setGithubError('GitHub URL is required');
      return;
    }
    if (!parsedRepo) {
      setGithubError(
        'Invalid GitHub URL. Use HTTPS (https://github.com/owner/repo) or SSH (git@github.com:owner/repo) format'
      );
      return;
    }
    const trimmedScript = githubStartupScript.trim();
    createFromGithub.mutate({
      githubUrl: githubUrl.trim(),
      startupScriptCommand:
        githubScriptType === 'command' && trimmedScript ? trimmedScript : undefined,
      startupScriptPath: githubScriptType === 'path' && trimmedScript ? trimmedScript : undefined,
    });
  };

  const handleImportSuccess = async () => {
    await invalidateProjectLists(utils);
    await navigate('/projects');
  };

  const handleTerminalClose = useCallback(() => {
    setTerminalOpen(false);
    // Re-check auth after terminal closes
    runInBackground(refetchAuth());
    void refreshCLIHealth();
  }, [refetchAuth, refreshCLIHealth]);

  const localFormProps = {
    error,
    repoPath,
    setRepoPath,
    factoryConfigExists: factoryConfig?.exists === true,
    scriptType,
    setScriptType,
    startupScript,
    setStartupScript,
    onSubmit: handleLocalSubmit,
    isSubmitting: createProject.isPending,
    submitLabel: 'Add project',
    submittingLabel: 'Adding…',
  } satisfies Omit<
    ProjectRepoFormProps,
    'helperText' | 'idPrefix' | 'footerActions' | 'submitFullWidth'
  >;

  const githubFormProps = {
    error: githubError,
    githubUrl,
    setGithubUrl,
    parsedRepo,
    authStatus,
    isCheckingAuth,
    authError,
    // Only a failed check shows Retry, so fetching then means a retry is in flight.
    isRetryingAuth: Boolean(authError) && isFetchingAuth,
    onRetryAuth: () => {
      runInBackground(refetchAuth(), "Couldn't check GitHub authentication.");
    },
    onOpenTerminal: () => setTerminalOpen(true),
    scriptType: githubScriptType,
    setScriptType: setGithubScriptType,
    startupScript: githubStartupScript,
    setStartupScript: setGithubStartupScript,
    onSubmit: handleGithubSubmit,
    isSubmitting: createFromGithub.isPending,
    submitLabel: 'Clone & add project',
    submittingLabel: 'Cloning…',
  };

  const newFormProps = {
    ...newProject,
    githubUser,
    isCheckingAuth,
    authError,
    isRetryingAuth: githubFormProps.isRetryingAuth,
    githubCliMissing:
      authStatus?.authenticated === false && /not installed/i.test(authStatus.error ?? ''),
    onRetryAuth: githubFormProps.onRetryAuth,
    onOpenTerminal: githubFormProps.onOpenTerminal,
    submitLabel: 'Create project',
    submittingLabel: 'Creating…',
  };

  /** The three sources; `idPrefix` keeps ids unique between the onboarding and normal views. */
  const renderSources = ({
    idPrefix,
    localHelperText,
    footerActions,
    submitFullWidth,
  }: {
    idPrefix: string;
    localHelperText: string;
    footerActions?: React.ReactNode;
    submitFullWidth?: boolean;
  }) => (
    <Tabs value={source} onValueChange={(v) => setSource(v as ProjectSource)}>
      <TabsList className="w-full">
        <TabsTrigger value="local" className="flex-1">
          Local Path
        </TabsTrigger>
        <TabsTrigger value="github" className="flex-1">
          GitHub URL
        </TabsTrigger>
        <TabsTrigger value="new" className="flex-1">
          New
        </TabsTrigger>
      </TabsList>
      <TabsContent value="local">
        <ProjectRepoForm
          {...localFormProps}
          helperText={localHelperText}
          idPrefix={idPrefix}
          footerActions={footerActions}
          submitFullWidth={submitFullWidth}
        />
      </TabsContent>
      <TabsContent value="github">
        <GithubUrlForm
          {...githubFormProps}
          idPrefix={`${idPrefix}-gh`}
          footerActions={footerActions}
          submitFullWidth={submitFullWidth}
        />
      </TabsContent>
      <TabsContent value="new">
        <NewProjectForm
          {...newFormProps}
          idPrefix={`${idPrefix}-create`}
          footerActions={footerActions}
          submitFullWidth={submitFullWidth}
        />
      </TabsContent>
    </Tabs>
  );

  const sourceSelector = renderSources({
    idPrefix: 'onboard',
    localHelperText: 'Path to a git repository on your local machine.',
    submitFullWidth: true,
  });

  if (projects === undefined) {
    if (projectsError) {
      return (
        <PageShell title="New Project" hideTitle className="mx-auto max-w-lg">
          <StatusCallout
            role="alert"
            tone="danger"
            title="Couldn't load projects"
            action={
              <>
                <Button variant="outline" size="sm" onClick={() => void refetchProjects()}>
                  Retry
                </Button>
                <Button variant="ghost" size="sm" asChild>
                  <Link to="/projects">Back to projects</Link>
                </Button>
              </>
            }
          >
            {projectsError.message}
          </StatusCallout>
        </PageShell>
      );
    }
    return (
      <output className="flex h-full items-center justify-center gap-2 p-6">
        <Spinner className="size-5" aria-hidden="true" />
        <span className="text-muted-foreground">Loading projects…</span>
      </output>
    );
  }

  // Onboarding view when no projects exist
  if (!hasExistingProjects) {
    return (
      <PageShell
        title="New Project"
        hideTitle
        className="flex min-h-full flex-col items-center justify-center"
      >
        <div className="w-full max-w-lg space-y-8">
          <div className="flex flex-col items-center space-y-4">
            <Logo iconClassName="size-16" textClassName="text-2xl" className="flex-col gap-3" />
            <p className="text-muted-foreground">
              Autonomous software development orchestration system
            </p>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Get started</CardTitle>
              <CardDescription>
                Add your first repository, or create a new one, to begin using FactoryFactory.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <OnboardingCliHealth onOpenTerminal={() => setTerminalOpen(true)} />

              <div className="my-4 border-t" />

              {sourceSelector}

              <div className="relative my-4">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-background px-2 text-muted-foreground">Or</span>
                </div>
              </div>

              <DataImportButton
                onImportSuccess={() => {
                  runInBackground(handleImportSuccess(), "Couldn't open projects after import.");
                }}
                variant="outline"
                className="w-full"
              >
                Import from Backup
              </DataImportButton>
            </CardContent>
          </Card>
        </div>

        <SetupTerminalModal open={terminalOpen} onClose={handleTerminalClose} />
      </PageShell>
    );
  }

  // Normal view when projects already exist
  return (
    <PageShell
      title="Add project"
      description="Add a repository to manage with FactoryFactory"
      className="mx-auto max-w-2xl"
    >
      <HeaderLeftStartSlot>
        <ProjectSelectorDropdown
          selectedProjectSlug={selectedProjectSlug}
          onRetryProjects={
            projectsError
              ? () => {
                  void refetchProjects();
                }
              : undefined
          }
          onMenuOpen={handleProjectMenuOpen}
          onProjectChange={handleProjectChange}
          onCurrentProjectSelect={handleCurrentProjectSelect}
          projects={projects}
          showLeadingSlash
          triggerId="new-project-header-project-select"
        />
      </HeaderLeftStartSlot>

      <Card>
        <CardHeader>
          <CardTitle>Repository details</CardTitle>
          <CardDescription>
            Provide a local path, clone from GitHub, or create a new repository.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {renderSources({
            idPrefix: 'new',
            localHelperText:
              'Path to a git repository on your local machine. The project name will be derived from the directory name.',
            footerActions: (
              <Button variant="secondary" asChild>
                <Link to={selectedProjectHref}>Cancel</Link>
              </Button>
            ),
          })}
        </CardContent>
      </Card>

      <SetupTerminalModal open={terminalOpen} onClose={handleTerminalClose} />
    </PageShell>
  );
}
