import { FolderIcon } from '@phosphor-icons/react/dist/csr/Folder';
import { Link, Navigate, useSearchParams } from 'react-router';
import { SettingsSection } from '@/client/components/settings-section';
import { useProjectList } from '@/client/data/project-queries';
import { ClaudeAccountsSettings } from '@/client/features/claude-accounts';
import { CodexAccountsSettings } from '@/client/features/codex-accounts';
import { SlackSettings } from '@/client/features/slack';
import { AdversarialReviewSection } from './adversarial-review-section';
import { AppearanceSettingsSection } from './appearance-settings-section';
import { ChatProviderDefaultsSection } from './chat-provider-defaults-section';
import { ChildWorkspaceSettingsSection } from './child-workspace-settings-section';
import { CliAuthSection } from './cli-auth-section';
import { IdeSettingsSection } from './ide-settings-section';
import { NewProjectDirectorySection } from './new-project-directory-section';
import { NotificationSettingsSection } from './notification-settings-section';
import { ProjectSettingsRow } from './project-settings-row';
import { RatchetSettingsSection } from './ratchet-settings-section';
import { SettingsPageLayout } from './settings-page-layout';
import { SystemSettingsSection } from './system-settings-section';
import { TicketDispatchSettingsSection } from './ticket-dispatch-settings-section';
import { VoiceModeSection } from './voice-mode-section';

function ProjectSettingsAccordion() {
  const [searchParams, setSearchParams] = useSearchParams();
  const expandedProject = searchParams.get('project');
  const query = useProjectList();
  const setExpanded = (slug: string, open: boolean) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (open) {
          next.set('project', slug);
        } else {
          next.delete('project');
        }
        return next;
      },
      { replace: true }
    );
  };
  return (
    <SettingsSection
      title="Project settings"
      icon={<FolderIcon className="size-5" />}
      description="Expand a project to configure its scripts and issue tracking."
      query={query}
      errorTitle="Couldn't load projects"
    >
      {(projects) =>
        projects.length ? (
          <ul className="divide-y rounded-md border">
            {projects.map((project) => (
              <ProjectSettingsRow
                key={project.id}
                project={project}
                open={expandedProject === project.slug}
                onOpenChange={(open) => setExpanded(project.slug, open)}
              />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            No projects yet.{' '}
            <Link className="underline" to="/projects/new">
              Add a project
            </Link>
          </p>
        )
      }
    </SettingsSection>
  );
}

function SettingsContent({ section }: { section: string }) {
  switch (section) {
    case 'general':
      return (
        <>
          <NotificationSettingsSection />
          <IdeSettingsSection />
          <NewProjectDirectorySection />
          <ChatProviderDefaultsSection />
        </>
      );
    case 'workspace':
      return (
        <>
          <ChildWorkspaceSettingsSection />
          <TicketDispatchSettingsSection />
          <RatchetSettingsSection />
          <AdversarialReviewSection />
        </>
      );
    case 'integrations':
      return (
        <>
          <ClaudeAccountsSettings />
          <CodexAccountsSettings />
          <CliAuthSection />
          <SlackSettings />
        </>
      );
    case 'appearance':
      return <AppearanceSettingsSection />;
    case 'voice':
      return <VoiceModeSection />;
    case 'system':
      return <SystemSettingsSection />;
    case 'project':
      return <ProjectSettingsAccordion />;
    default:
      return <Navigate to="/admin" replace />;
  }
}

/** The settings page at `/admin/:section`; an unknown section returns to General. */
export function SettingsPage({ section }: { section: string }) {
  return (
    <SettingsPageLayout>
      <SettingsContent section={section} />
    </SettingsPageLayout>
  );
}
