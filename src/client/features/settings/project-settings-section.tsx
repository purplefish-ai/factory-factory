import { SettingsSection } from '@/client/components/settings-section';
import { isChiefOfStaffKind } from '@/client/lib/project-kind';
import type { PublicIssueTrackerConfig } from '@/shared/schemas/issue-tracker-config.schema';
import { ProjectIssueTrackingCard } from './issue-tracking-section';
import { ProjectFactoryConfigCard } from './project-factory-config-card';

export interface SettingsProject {
  id: string;
  slug: string;
  name: string;
  /** Absent means a code project. */
  kind?: string;
  issueProvider: string;
  issueTrackerConfig: PublicIssueTrackerConfig | null;
}

export function ProjectSettingsSection({ project: selectedProject }: { project: SettingsProject }) {
  if (isChiefOfStaffKind(selectedProject.kind)) {
    return (
      <SettingsSection
        title="Built-in project"
        headingLevel={4}
        description="The Chief of Staff is built in. It keeps its own private repository, so it has no issue tracker, startup script, GitHub remote or repository path to configure, and it cannot be archived."
      >
        <p className="text-sm text-muted-foreground">
          Use it to start conversations with your Chief of Staff, as in any other project.
        </p>
      </SettingsSection>
    );
  }
  return (
    <div className="space-y-6">
      <ProjectFactoryConfigCard
        key={`factory-${selectedProject.id}`}
        projectId={selectedProject.id}
        projectName={selectedProject.name}
      />
      <ProjectIssueTrackingCard
        key={`issues-${selectedProject.id}`}
        projectId={selectedProject.id}
        projectName={selectedProject.name}
        currentProvider={selectedProject.issueProvider}
        issueTrackerConfig={selectedProject.issueTrackerConfig}
      />
    </div>
  );
}
