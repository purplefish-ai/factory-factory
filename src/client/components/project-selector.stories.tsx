import type { Meta, StoryObj } from '@storybook/react';
import { type ReactNode, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { expect, fn, userEvent, within } from 'storybook/test';
import { ProjectSelectorDropdown } from './project-selector';

const projectChange = fn();
const currentProject = fn();
const retryProjects = fn();

export function ProjectPath({ path, children }: { path?: string; children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const destination = path ?? '/';
  useEffect(() => {
    if (`${pathname}${search}` !== destination) {
      void navigate(destination, { replace: true });
    }
  }, [destination, pathname, search, navigate]);
  return children;
}

const meta = {
  title: 'Navigation/ProjectSelector',
  component: ProjectSelectorDropdown,
  excludeStories: ['ProjectPath'],
  decorators: [
    (Story, context) => (
      <ProjectPath path={context.parameters.projectPath}>
        <Story />
      </ProjectPath>
    ),
  ],
  args: {
    selectedProjectSlug: 'alpha',
    projects: [
      { id: 'a', slug: 'alpha', name: 'Alpha' },
      { id: 'b', slug: 'beta', name: 'Beta' },
    ],
    onProjectChange: projectChange,
    onCurrentProjectSelect: currentProject,
  },
  beforeEach: () => {
    projectChange.mockClear();
    currentProject.mockClear();
    retryProjects.mockClear();
  },
} satisfies Meta<typeof ProjectSelectorDropdown>;
export default meta;
type Story = StoryObj<typeof meta>;
async function openMenu(canvasElement: HTMLElement) {
  await userEvent.click(within(canvasElement).getByRole('button', { name: /Open project menu/ }));
  return within(document.body);
}
export const ProjectActions: Story = {
  play: async ({ canvasElement, args }) => {
    let screen = await openMenu(canvasElement);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Alpha' }));
    await expect(args.onCurrentProjectSelect).toHaveBeenCalledOnce();
    screen = await openMenu(canvasElement);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Beta' }));
    await expect(args.onProjectChange).toHaveBeenLastCalledWith('beta');
    screen = await openMenu(canvasElement);
    await userEvent.click(screen.getByRole('menuitem', { name: /Create project/ }));
    await expect(args.onProjectChange).toHaveBeenLastCalledWith('__create__');
    screen = await openMenu(canvasElement);
    await userEvent.click(screen.getByRole('menuitem', { name: /Manage projects/ }));
    await expect(args.onProjectChange).toHaveBeenLastCalledWith('__manage__');
  },
};
export const RetryProjects: Story = {
  args: { projects: undefined, selectedProjectSlug: '', onRetryProjects: retryProjects },
  play: async ({ canvasElement, args }) => {
    const screen = await openMenu(canvasElement);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Retry projects' }));
    await expect(args.onRetryProjects).toHaveBeenCalledOnce();
    await expect(args.onProjectChange).not.toHaveBeenCalled();
  },
};
export const KeyboardNavigation: Story = {
  play: async ({ canvasElement, args }) => {
    within(canvasElement)
      .getByRole('button', { name: /Open project menu/ })
      .focus();
    await userEvent.keyboard('{ArrowDown}b{Enter}');
    await expect(args.onProjectChange).toHaveBeenCalledWith('beta');
  },
};
export const ModifiedClick: Story = {
  play: async ({ canvasElement, args, parameters }) => {
    const screen = await openMenu(canvasElement);
    const beta = screen.getByRole('menuitem', { name: 'Beta' });
    await expect(beta).toHaveAttribute(
      'href',
      parameters.projectPath ? '/projects/beta/agents?kind=event' : '/projects/beta/workspaces'
    );
    let browserDefaultAvailable = false;
    // Observe React's handling, then stop synthetic navigation from leaving the
    // test frame. A real browser follows the href in a new tab.
    document.addEventListener(
      'click',
      (event) => {
        browserDefaultAvailable = !event.defaultPrevented;
        event.preventDefault();
      },
      { once: true }
    );
    beta.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }));
    await expect(browserDefaultAvailable).toBe(true);
    await expect(args.onProjectChange).not.toHaveBeenCalled();
  },
};
export const PhoneLongProjectName: Story = {
  args: { projects: [{ id: 'a', slug: 'alpha', name: 'Factory Factory platform infrastructure' }] },
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement }) => {
    const screen = await openMenu(canvasElement);
    await expect(
      screen.getByRole('menuitem', { name: 'Factory Factory platform infrastructure' })
    ).toBeVisible();
  },
};

export const EventAgentModifiedClick: Story = {
  ...ModifiedClick,
  parameters: { projectPath: '/projects/alpha/agents/event-1?kind=event' },
};

export const BoardCounts: Story = {
  args: {
    projects: [
      { id: 'a', slug: 'alpha', name: 'Alpha', boardCounts: { working: 4, waiting: 2 } },
      { id: 'b', slug: 'beta', name: 'Beta', boardCounts: { working: 0, waiting: 0 } },
    ],
  },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByLabelText('Needs attention 2 Working 4')).not.toBeInTheDocument();
    await openMenu(canvasElement);
    await expect(within(document.body).getByRole('menuitem', { name: /Beta/ })).toBeVisible();
    await expect(within(document.body).getByLabelText('Needs attention 2 Working 4')).toBeVisible();
    await expect(within(document.body).getByLabelText('Needs attention 0 Working 0')).toBeVisible();
    await expect(args.onCurrentProjectSelect).not.toHaveBeenCalled();
  },
};
/** On desktop the name opens the board; only the caret opens the menu, under the name. */
export const DesktopNameOpensBoard: Story = {
  globals: { viewport: { value: 'desktop', isRotated: false } },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    const name = canvas.getByRole('link', { name: 'Alpha' });
    await expect(name).toHaveAttribute('href', '/projects/alpha/workspaces');
    await userEvent.click(name);
    await expect(args.onCurrentProjectSelect).toHaveBeenCalledOnce();
    await expect(within(document.body).queryByRole('menu')).not.toBeInTheDocument();
    const screen = await openMenu(canvasElement);
    await expect(screen.getByRole('menuitem', { name: 'Beta' })).toBeVisible();
    const menuLeft = screen.getByRole('menu').getBoundingClientRect().left;
    await expect(Math.abs(menuLeft - name.getBoundingClientRect().left)).toBeLessThanOrEqual(1);
  },
};
export const PhoneNameOpensMenu: Story = {
  globals: { viewport: { value: 'phone', isRotated: false } },
  play: async ({ canvasElement, args }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('link')).not.toBeInTheDocument();
    await userEvent.click(canvas.getByText('Alpha', { exact: true }));
    await expect(within(document.body).getByRole('menuitem', { name: 'Beta' })).toBeVisible();
    await expect(args.onCurrentProjectSelect).not.toHaveBeenCalled();
  },
};
export const PhoneNameFits: Story = {
  args: { projects: [{ id: 'a', slug: 'alpha', name: 'Iron Fillet' }] },
  globals: { viewport: { value: 'phone', isRotated: false } },
  render: (args) => (
    <div style={{ width: 240 }}>
      <ProjectSelectorDropdown {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText('Iron Fillet', { exact: true })).toBeVisible();
    await expect(within(canvasElement).queryByText('IF', { exact: true })).not.toBeInTheDocument();
  },
};
export const PhoneNameCramped: Story = {
  ...PhoneNameFits,
  render: (args) => (
    <div style={{ width: 60 }}>
      <ProjectSelectorDropdown {...args} />
    </div>
  ),
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText('IF', { exact: true })).toBeVisible();
    await expect(within(canvasElement).getByText('Iron Fillet', { exact: true })).not.toBeVisible();
  },
};
export const PhoneBoardCounts: Story = {
  ...BoardCounts,
  globals: { viewport: { value: 'phone', isRotated: false } },
};

export const PhoneNoSelection: Story = {
  ...PhoneNameCramped,
  args: { selectedProjectSlug: '', projects: [] },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(
      canvas.getByRole('button', { name: 'Open project menu: Select a project' })
    ).toBeEnabled();
    await expect(canvas.queryByText('SAP', { exact: true })).not.toBeInTheDocument();
  },
};

/** The Chief of Staff is pinned first with an icon and a separator before the code projects. */
export const ChiefOfStaffPinned: Story = {
  args: {
    selectedProjectSlug: 'chief-of-staff',
    projects: [
      { id: 'c', slug: 'chief-of-staff', name: 'Chief of Staff', kind: 'CHIEF_OF_STAFF' },
      { id: 'a', slug: 'alpha', name: 'Alpha' },
      { id: 'b', slug: 'beta', name: 'Beta' },
    ],
  },
  play: async ({ canvasElement }) => {
    const screen = await openMenu(canvasElement);
    const items = screen.getAllByRole('menuitem');
    await expect(items[0]).toHaveTextContent('Chief of Staff');
    await expect(items[0]?.querySelector('svg')).not.toBeNull();
    await expect(items[1]).toHaveTextContent('Alpha');
    await expect(items[1]?.querySelector('svg')).toBeNull();
  },
};
