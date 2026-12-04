import type { Meta, StoryObj } from '@storybook/react';
import { Navigate, Route, Routes, useParams } from 'react-router';
import { expect, fn, userEvent, within } from 'storybook/test';
import { z } from 'zod';
import {
  AppHeaderProvider,
  useAppHeaderSetters,
  useAppHeaderState,
} from '@/client/components/app-header-context';
import { useProjectBySlug, useProjectList } from '@/client/data/project-queries';
import { AppNavigationDataProvider } from '@/client/features/navigation';
import { useProjectReviewRequests } from '@/client/features/reviews/use-project-review-requests';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import ReviewsPage from './reviews';

const projects = [
  {
    id: 'alpha-id',
    slug: 'alpha',
    name: 'Alpha',
    githubOwner: 'org',
    githubRepo: 'alpha',
    issueProvider: 'GITHUB',
  },
  {
    id: 'beta-id',
    slug: 'beta',
    name: 'Beta',
    githubOwner: null,
    githubRepo: null,
    issueProvider: 'GITHUB',
  },
];

const slugInput = z.object({ slug: z.string() });

const handlers = {
  'project.list': () => projects,
  'project.getBySlug': (input: unknown) =>
    projects.find((project) => project.slug === slugInput.parse(input).slug),
  'prReview.listReviewRequests': () => ({
    prs: [],
    health: { isInstalled: true, isAuthenticated: true },
    error: null,
  }),
};

function ReviewsStory({ localOnly = false }: { localOnly?: boolean }) {
  return (
    <StoryTrpcProvider handlers={handlers}>
      <AppHeaderProvider>
        <ReviewsHeader />
        <Routes>
          <Route
            path="/"
            element={<Navigate replace to={`/projects/${localOnly ? 'beta' : 'alpha'}/reviews`} />}
          />
          <Route path="/projects/:slug/reviews" element={<ReviewsStoryNavigation />} />
        </Routes>
      </AppHeaderProvider>
    </StoryTrpcProvider>
  );
}

function ReviewsStoryNavigation() {
  const { slug = '' } = useParams();
  const list = useProjectList({ isArchived: false });
  const project = useProjectBySlug(slug);
  const reviews = useProjectReviewRequests(project.data);
  return (
    <AppNavigationDataProvider
      value={{
        projects: list.data,
        projectsError: null,
        refetchProjects: list.refetch,
        selectedProjectSlug: slug,
        selectedProjectId: project.data?.id,
        selectProjectSlug: fn(),
        issueProvider: 'GITHUB',
        serverWorkspaces: [],
        reviewCount: reviews.prs.filter((pr) => pr.reviewDecision !== 'APPROVED').length,
        agentsSummary: undefined,
        needsAttention: () => false,
        currentWorkspaceId: undefined,
      }}
    >
      <div className="h-60">
        <ReviewsPage />
      </div>
    </AppNavigationDataProvider>
  );
}

function ReviewsHeader() {
  const { title } = useAppHeaderState();
  const { setLeftStartSlot } = useAppHeaderSetters();
  return (
    <header className="flex items-center gap-3 border-b p-3">
      {title}
      <div ref={setLeftStartSlot} />
    </header>
  );
}
const meta = {
  title: 'Reviews/ReviewsPage',
  component: ReviewsStory,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof ReviewsStory>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SelectedProject: Story = {
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByRole('button', { name: /Open project menu/ })
    ).toBeVisible();
    await expect(await within(canvasElement).findByText('No review requests')).toBeVisible();
  },
};
export const LocalProject: Story = {
  args: { localOnly: true },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText('This project has no linked GitHub repository')
    ).toBeVisible();
  },
};
export const SwitchProject: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('button', { name: /Open project menu/ })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: /Open project menu/ }));
    await userEvent.click(await within(document.body).findByRole('menuitem', { name: 'Beta' }));
    await expect(await canvas.findByRole('button', { name: /Open project menu/ })).toBeVisible();
    await expect(
      await canvas.findByText('This project has no linked GitHub repository')
    ).toBeVisible();
  },
};
