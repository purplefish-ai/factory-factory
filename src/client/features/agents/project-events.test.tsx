// @vitest-environment jsdom
import { TRPCError } from '@trpc/server';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  Link,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router';
import { userEvent, within } from 'storybook/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import { getProjectSwitchPath } from '@/client/lib/project-navigation';
import { StoryTrpcProvider, type StoryTrpcHandlers } from '@/client/testing/storybook-trpc';
import {
  eventDetailInputSchema,
  eventListInputSchema,
  type EventSummary,
} from '@/shared/automation-event-history';
import { waitForReact } from '@/test-utils/react-act';
import { AgentsPage } from './agents-page';
import { eventAgentFixture } from './event-agent.test-support';
import { eventEvaluationFixture, eventRunFixture } from './event-history.story-fixtures';

const event: EventSummary = {
  id: 'event-pr',
  provider: 'SLACK',
  action: 'reaction_added',
  scopeId: 'C123',
  occurredAt: '2026-11-10T08:58:00.000Z',
  observedAt: '2026-11-10T08:59:00.000Z',
  sourceUrl: 'https://slack.com/archives/C123/p123',
};
const listPath = '/projects/demo/agents?view=events';
let root: Root;
let container: HTMLDivElement;
let screen: ReturnType<typeof within>;
let queries: ReturnType<typeof trpc.useUtils>['automation'];

function Browser() {
  queries = trpc.useUtils().automation;
  const { slug = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <AgentsPage
        project={{ id: `${slug}-id`, slug, name: slug }}
        renderEventCreation={() => null}
      />
      <output>
        {location.pathname}
        {location.search}
      </output>
      <button type="button" onClick={() => void navigate(-1)}>
        Back
      </button>
      <Link to={getProjectSwitchPath('other', location.pathname, location.search)}>
        Other project
      </Link>
    </>
  );
}

function render(handlers: StoryTrpcHandlers, path = listPath) {
  act(() =>
    root.render(
      <StoryTrpcProvider handlers={handlers}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/projects/:slug/agents/:id?" element={<Browser />} />
          </Routes>
        </MemoryRouter>
      </StoryTrpcProvider>
    )
  );
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  screen = within(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('keeps the next page reachable through an empty scan and follows a decision by keyboard', async () => {
  render(
    {
      'automation.listEvents': (input) => {
        const { projectId, provider, channelId, cursor } = eventListInputSchema
          .strip()
          .parse(input);
        if (projectId !== 'demo-id' || provider !== 'SLACK' || channelId !== 'C123') {
          throw new Error('Wrong filters');
        }
        return cursor === 'next'
          ? { items: [event], nextCursor: null }
          : { items: [], nextCursor: 'next' };
      },
      'automation.eventDetail': (input) => {
        const { projectId, eventId, cursor } = eventDetailInputSchema.strip().parse(input);
        if (projectId !== 'demo-id' || eventId !== event.id) {
          throw new Error('Wrong owner');
        }
        return {
          ...event,
          batches: [],
          decisions: [
            {
              agentId: cursor ? 'another' : 'agent',
              agentName: cursor ? 'Second automation' : 'React to alerts',
              evaluation: cursor
                ? eventEvaluationFixture({ id: 'second', runId: null })
                : eventEvaluationFixture({
                    runRelation: 'COALESCED',
                    status: 'SKIPPED',
                    reasonCode: 'REACTION_COALESCED',
                    explanation: null,
                  }),
            },
          ],
          nextCursor: cursor ? null : 'more',
        };
      },
    },
    `${listPath}&provider=SLACK&channelId=C123`
  );
  await waitForReact(() => expect(screen.getByText('Load more events')).toBeDefined());
  expect(screen.queryByText('No events yet')).toBeNull();
  await act(() => screen.getByText('Load more events').click());
  await waitForReact(() => expect(screen.getByRole('link', { name: /C123/ })).toBeDefined());
  const link = screen.getByRole('link', { name: /C123/ });
  expect(link.getAttribute('href')).toContain('eventId=event-pr');
  link.focus();
  await act(async () => userEvent.keyboard('{Enter}'));
  await waitForReact(() => expect(screen.getByText('Linked to existing run')).toBeDefined());
  expect(screen.getByRole('link', { name: /React to alerts/ }).getAttribute('href')).toBe(
    '/projects/demo/agents/agent?kind=event&history=events'
  );
  expect(screen.getByRole('link', { name: 'View run' }).getAttribute('href')).toBe(
    '/projects/demo/agents/agent?kind=event&runId=run-pr'
  );
  expect(container.querySelector(`a[href="${event.sourceUrl}"]`)).not.toBeNull();
  for (const prefix of ['Occurred', 'Observed', 'First evaluated']) {
    expect(container.textContent).toContain(prefix);
  }
  await act(() => screen.getByText('Load more decisions').click());
  await waitForReact(() => expect(screen.getByText('Second automation')).toBeDefined());
  await act(() => screen.getByText('Back').click());
  await waitForReact(() => expect(screen.getByRole('link', { name: /C123/ })).toBeDefined());
  expect(container.querySelector('output')?.textContent).toBe(
    `${listPath}&provider=SLACK&channelId=C123`
  );
});

it('applies source and repository filters in the URL and clears detail and filters on project switch', async () => {
  const github = {
    ...event,
    provider: 'GITHUB',
    scopeId: '555',
    action: 'opened',
    sourceUrl: 'https://github.com/example/repo/issues/1',
  };
  render(
    {
      'automation.listEvents': (input) => {
        const { projectId, provider, repositoryId, channelId } = eventListInputSchema
          .strip()
          .parse(input);
        const match =
          projectId === 'demo-id' && provider === 'GITHUB' && repositoryId === '555' && !channelId;
        return { items: match ? [github] : [], nextCursor: null };
      },
      'automation.eventDetail': () => ({
        ...github,
        batches: [],
        decisions: [
          { agentId: 'one', agentName: 'Only in demo', evaluation: eventEvaluationFixture() },
        ],
        nextCursor: null,
      }),
    },
    `${listPath}&provider=SLACK&channelId=C123`
  );
  await waitForReact(() => expect(screen.getByText('No events yet')).toBeDefined());
  await act(async () => userEvent.selectOptions(screen.getByLabelText('Source'), 'GITHUB'));
  await act(async () => userEvent.type(screen.getByLabelText('Repository ID'), '555{Enter}'));
  await waitForReact(() => expect(screen.getByRole('link', { name: /555/ })).toBeDefined());
  expect(container.querySelector('output')?.textContent).toBe(
    `${listPath}&provider=GITHUB&repositoryId=555`
  );
  await act(() => screen.getByRole('link', { name: /555/ }).click());
  await waitForReact(() => expect(screen.getByText('Only in demo')).toBeDefined());
  await act(() => screen.getByText('Other project').click());
  expect(screen.queryByText('Only in demo')).toBeNull();
  expect(container.querySelector('output')?.textContent).toBe('/projects/other/agents?view=events');
  await waitForReact(() => expect(screen.getByText('No events yet')).toBeDefined());
});

it('shows loading, a retryable failure, then an empty result', async () => {
  let fail = true;
  render({
    'automation.listEvents': () => {
      if (fail) {
        throw new Error('Temporarily unavailable');
      }
      return { items: [], nextCursor: null };
    },
  });
  expect(screen.getByText('Loading events…')).toBeDefined();
  await waitForReact(() => expect(screen.getByText('Retry')).toBeDefined());
  fail = false;
  await act(() => screen.getByText('Retry').click());
  await waitForReact(() => expect(screen.getByText('No events yet')).toBeDefined());
});

it('gives no details for expired or deleted evidence', async () => {
  render(
    {
      'automation.eventDetail': () => {
        throw new TRPCError({ code: 'NOT_FOUND' });
      },
    },
    `${listPath}&eventId=gone`
  );
  await waitForReact(() => expect(screen.getByText('History unavailable')).toBeDefined());
  expect(container.querySelector('[data-evaluation-id]')).toBeNull();
});

const automationPath = '/projects/demo/agents/event-agent?kind=event';
const historyHandlers = {
  'automation.get': () => ({ ...eventAgentFixture(), projectId: 'demo-id' }),
  'periodicTask.list': () => [],
  'automation.list': () => ({ items: [], nextCursor: null }),
  'automation.listEvents': () => ({ items: [], nextCursor: null }),
  'automation.runs': () => ({ items: [eventRunFixture()], nextCursor: null }),
  'automation.evaluations': () => ({ items: [eventEvaluationFixture()], nextCursor: null }),
};

it('keeps the event and its decisions visible when refreshing returns NOT_FOUND', async () => {
  let missing = false;
  render(
    {
      'automation.eventDetail': () => {
        if (missing) {
          throw new TRPCError({ code: 'NOT_FOUND' });
        }
        return {
          ...event,
          batches: [],
          decisions: [
            {
              agentId: 'agent',
              agentName: 'React to alerts',
              evaluation: eventEvaluationFixture(),
            },
          ],
          nextCursor: null,
        };
      },
    },
    `${listPath}&eventId=${event.id}`
  );
  await waitForReact(() => expect(screen.getByText('React to alerts')).toBeDefined());
  missing = true;
  await act(() => queries.eventDetail.refetch());
  await waitForReact(() => expect(container.textContent).toContain("Couldn't refresh decisions"));
  expect(screen.getByText('React to alerts')).toBeDefined();
  expect(screen.getByText('Channel C123')).toBeDefined();
});

it.each([
  ['NOT_FOUND', 'History unavailable'],
  ['INTERNAL_SERVER_ERROR', "Couldn't load run"],
] as const)('shows the initial run error for %s without cached data', async (code, message) => {
  render(
    {
      ...historyHandlers,
      'automation.runDetail': () => {
        throw new TRPCError({ code });
      },
    },
    `${automationPath}&runId=gone`
  );
  await waitForReact(() => expect(screen.getByText(message)).toBeDefined());
  expect(container.querySelector('[data-run-id]')).toBeNull();
});

it.each(['NOT_FOUND', 'INTERNAL_SERVER_ERROR'] as const)(
  'keeps the exact run and workspace link when refreshing returns %s',
  async (code) => {
    let fail = false;
    render(
      {
        ...historyHandlers,
        'automation.runDetail': () => {
          if (fail) {
            throw new TRPCError({ code });
          }
          return eventRunFixture();
        },
      },
      `${automationPath}&runId=run-pr`
    );
    const workspace = '[data-run-id="run-pr"] a[href="/projects/demo/workspaces/workspace-pr"]';
    await waitForReact(() => expect(container.querySelector(workspace)).not.toBeNull());
    fail = true;
    await act(() => queries.runDetail.refetch());
    await waitForReact(() => expect(container.textContent).toContain("Couldn't refresh run"));
    expect(container.querySelector(workspace)).not.toBeNull();
    fail = false;
    await act(() => screen.getByText('Retry').click());
    await waitForReact(() => expect(container.textContent).not.toContain("Couldn't refresh run"));
  }
);

it('opens project Events separately and returns to the selected automation with Back', async () => {
  render(historyHandlers, automationPath);
  await waitForReact(() => expect(screen.getByRole('link', { name: 'Events' })).toBeDefined());
  await act(() => screen.getByRole('link', { name: 'Events' }).click());
  await waitForReact(() => expect(screen.getByText('No events yet')).toBeDefined());
  expect(container.querySelector('output')?.textContent).toBe(listPath);
  await act(() => screen.getByText('Back').click());
  await waitForReact(() =>
    expect(container.querySelector('main h2')?.textContent).toBe('Investigate labeled issues')
  );
});

it('links from run and evaluation rows and resolves the exact run even after expiry', async () => {
  let runPages = 0;
  render(
    {
      ...historyHandlers,
      'automation.runs': () => {
        runPages++;
        return historyHandlers['automation.runs']();
      },
      'automation.runDetail': (input) => {
        expect(input).toEqual({ projectId: 'demo-id', agentId: 'event-agent', runId: 'run-pr' });
        return eventRunFixture({ eventId: null });
      },
    },
    automationPath
  );
  const selector = 'a[href="/projects/demo/agents?view=events&eventId=event-pr"]';
  await waitForReact(() =>
    expect(container.querySelector(`[data-run-id] ${selector}`)).not.toBeNull()
  );
  await act(() => screen.getByRole('tab', { name: 'Events' }).click());
  await waitForReact(() =>
    expect(container.querySelector(`[data-evaluation-id] ${selector}`)).not.toBeNull()
  );
  await act(() => screen.getByText('View run').click());
  await waitForReact(() => expect(screen.getByText('History unavailable')).toBeDefined());
  expect(runPages).toBe(1);
  expect(
    container.querySelector(
      '[data-run-id="run-pr"] a[href="/projects/demo/workspaces/workspace-pr"]'
    )
  ).not.toBeNull();
  await act(() => screen.getByText('Back').click());
  await waitForReact(() =>
    expect(container.querySelector(`[data-evaluation-id] ${selector}`)).not.toBeNull()
  );
  expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true');
  expect(container.querySelector('output')?.textContent).toBe(`${automationPath}&history=events`);
});

it('opens linked history directly on its decisions', async () => {
  render(historyHandlers, `${automationPath}&history=events`);
  await waitForReact(() => expect(container.querySelector('[data-evaluation-id]')).not.toBeNull());
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Events' }));
  await act(() => screen.getByRole('tab', { name: 'Runs' }).click());
  await waitForReact(() => expect(container.querySelector('[data-run-id]')).not.toBeNull());
  expect(container.querySelector('output')?.textContent).toBe(`${automationPath}&history=runs`);
});
