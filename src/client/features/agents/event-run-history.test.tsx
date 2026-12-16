// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { createStoryTrpcClient } from '@/client/testing/storybook-trpc';
import { waitForCheck } from '@/test-utils/react-act';
import { eventRunFixture, eventRunPageFixture } from './event-history.story-fixtures';
import { EventRunHistory } from './event-run-history';
import { slackPermalink } from './event-run-slack-deliveries';
import type { EventRun } from './types';

/** The procedure input: tRPC's infinite hook adds `direction`, which the server strips. */
const historyInput = z.strictObject({
  projectId: z.string(),
  agentId: z.string(),
  cursor: z.string().optional(),
  direction: z.literal('forward').optional(),
});

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let requests: z.infer<typeof historyInput>[];
let pages: Record<string, { items: EventRun[]; nextCursor: string | null }>;
let failure: string | null;
let reviewDelivery: ReturnType<typeof vi.fn<(input: unknown) => unknown>>;

function render(renderRunActions?: (run: EventRun) => React.ReactNode) {
  const client = createStoryTrpcClient({
    handlers: {
      'automation.runs': (input) => {
        const parsed = historyInput.parse(input);
        requests.push(parsed);
        if (failure) {
          throw new Error(failure);
        }
        return pages[parsed.cursor ?? 'first'];
      },
      'automation.reviewSlackDelivery': (input) => reviewDelivery(input),
    },
  });
  act(() =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <EventRunHistory
              projectId="owner"
              agentId="event-agent"
              projectSlug="owner-slug"
              renderRunActions={renderRunActions}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </trpc.Provider>
    )
  );
}

function runArticle(runId: string) {
  const article = container.querySelector(`[data-run-id="${runId}"]`);
  if (!(article instanceof HTMLElement)) {
    throw new Error(`Missing run ${runId}`);
  }
  return article;
}

function button(text: string) {
  const found = [...container.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === text
  );
  if (!found) {
    throw new Error(`Missing button ${text}`);
  }
  return found;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  requests = [];
  failure = null;
  reviewDelivery = vi.fn();
  pages = { first: { items: eventRunPageFixture(), nextCursor: null } };
});

afterEach(() => {
  act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

describe('EventRunHistory', () => {
  it('validates Slack links when the browser URL constructor has no static parse method', () => {
    vi.stubGlobal(
      'URL',
      new Proxy(URL, {
        get: (target, property, receiver) =>
          property === 'parse' ? undefined : Reflect.get(target, property, receiver),
      })
    );

    expect(slackPermalink('https://slack.com/archives/C1/p0')).toBe(
      'https://slack.com/archives/C1/p0'
    );
    expect(slackPermalink('https://team.slack.com/archives/C1/p1')).toBe(
      'https://team.slack.com/archives/C1/p1'
    );
    expect(slackPermalink('https://slack.com.example.test/archives/C1/p0')).toBeNull();
    expect(slackPermalink('http://slack.com/archives/C1/p0')).toBeNull();
    expect(slackPermalink('invalid')).toBeNull();
  });

  it('disables other Slack review actions while a shared review mutation is pending', async () => {
    const first = eventRunFixture({
      slackDeliveries: [
        {
          id: 'uncertain-first',
          lane: 'THREAD',
          kind: 'FINAL',
          status: 'UNCERTAIN',
          permalink: null,
          reasonCode: null,
        },
      ],
    });
    pages.first = { items: [first, { ...first, id: 'run-second' }], nextCursor: null };
    const pending = Promise.withResolvers<void>();
    reviewDelivery.mockReturnValue(pending.promise);
    render();
    const reviewButtons = () =>
      [...container.querySelectorAll('button')].filter(
        (item) => item.textContent === 'Mark reviewed'
      );
    await waitForCheck(() => expect(reviewButtons()).toHaveLength(2));
    await act(() => reviewButtons()[0]?.click());
    await waitForCheck(() =>
      expect(reviewButtons().map((item) => item.disabled)).toEqual([true, true])
    );
    await act(() => pending.resolve());
  });

  it('shows Slack receipts and lets the owning project review an uncertain thread reply', async () => {
    const run = eventRunFixture({
      slackSourceUrl: 'https://slack.com/archives/C1/p0',
      slackDeliveries: [
        {
          id: 'sent',
          lane: 'THREAD',
          kind: 'FINDING',
          status: 'SENT',
          permalink: 'https://slack.com/archives/C1/p1',
          reasonCode: null,
        },
        {
          id: 'uncertain',
          lane: 'THREAD',
          kind: 'FINAL',
          status: 'UNCERTAIN',
          permalink: null,
          reasonCode: null,
        },
        {
          id: 'failed',
          lane: 'OUTCOME_DM',
          kind: 'OUTCOME',
          status: 'FAILED',
          permalink: null,
          reasonCode: 'SLACK_POST_MISSING_SCOPE',
        },
      ],
    });
    pages.first = { items: [run], nextCursor: null };
    reviewDelivery.mockImplementation(() => {
      pages.first = {
        items: [
          {
            ...run,
            slackDeliveries: run.slackDeliveries?.map((receipt) =>
              receipt.id === 'uncertain' ? { ...receipt, status: 'REVIEWED' } : receipt
            ),
          },
        ],
        nextCursor: null,
      };
      return undefined;
    });
    render();

    await waitForCheck(() =>
      expect(runArticle(run.id).textContent).toContain('Unable to confirm delivery')
    );
    const article = runArticle(run.id);
    expect(
      article.querySelector('a[href="https://slack.com/archives/C1/p0"]')?.textContent
    ).toContain('View Slack message');
    expect(
      article.querySelector('a[href="https://slack.com/archives/C1/p1"]')?.textContent
    ).toContain('View Slack reply');
    expect(article.textContent).toContain('Outcome DM');
    expect(article.textContent).toContain('Delivery failed');
    expect(article.textContent).toContain('Add the chat:write scope');
    await act(() => button('Mark reviewed').click());
    expect(reviewDelivery).toHaveBeenCalledWith({
      projectId: 'owner',
      agentId: 'event-agent',
      runId: run.id,
      deliveryId: 'uncertain',
    });
    await waitForCheck(() => expect(article.textContent).toContain('Reviewed'));
  });

  it('shows reply forwarding notices and explains how to repair missing Slack scope', async () => {
    const run = eventRunFixture({
      slackDeliveries: [
        {
          id: 'notice-sent',
          lane: 'FOLLOWUP_NOTICE',
          kind: 'FOLLOWUP_NOTICE',
          status: 'SENT',
          permalink: 'https://slack.com/archives/C1/p1',
          reasonCode: null,
        },
        {
          id: 'notice-failed',
          lane: 'FOLLOWUP_NOTICE',
          kind: 'FOLLOWUP_NOTICE',
          status: 'FAILED',
          permalink: null,
          reasonCode: 'SLACK_POST_MISSING_SCOPE',
        },
      ],
    });
    pages.first = { items: [run], nextCursor: null };
    render();

    await waitForCheck(() => {
      expect(runArticle(run.id).textContent).toContain('Slack reply forwarding notice');
      expect(runArticle(run.id).textContent).toContain(
        'Add the chat:write scope to the Slack app, then reinstall it. Reconnect the bot in Factory Factory. Reply forwarding starts after the bot posts the notice.'
      );
      expect(
        runArticle(run.id).querySelector('a[href="https://slack.com/archives/C1/p1"]')?.textContent
      ).toContain('View Slack notice');
    });
  });

  it('lets the owning project post a new forwarding notice after checking Slack', async () => {
    const run = eventRunFixture({
      slackDeliveries: [
        {
          id: 'notice-uncertain',
          lane: 'FOLLOWUP_NOTICE',
          kind: 'FOLLOWUP_NOTICE',
          status: 'UNCERTAIN',
          permalink: null,
          reasonCode: 'SLACK_POST_UNCONFIRMED',
        },
      ],
    });
    pages.first = { items: [run], nextCursor: null };
    render();

    await waitForCheck(() => {
      expect(runArticle(run.id).textContent).toContain('Check the Slack thread first.');
      expect(runArticle(run.id).textContent).toContain('This posts a new forwarding notice.');
    });
    await act(() => button('Post a new notice').click());
    expect(reviewDelivery).toHaveBeenCalledWith({
      projectId: 'owner',
      agentId: 'event-agent',
      runId: run.id,
      deliveryId: 'notice-uncertain',
    });
  });

  it('labels an archived workspace while keeping its run outcome and pull request', async () => {
    pages.first = {
      items: [eventRunFixture({ workspaceStatus: 'ARCHIVED' })],
      nextCursor: null,
    };
    render();

    await waitForCheck(() =>
      expect(runArticle('run-pr').textContent).toContain('Workspace archived')
    );
    const archived = runArticle('run-pr');
    expect(archived.textContent).toContain('PR created');
    expect(archived.querySelector('a[href*="/workspaces/"]')).toBeNull();
    expect(
      archived.querySelector('a[href="https://github.com/example/repo/pull/42"]')
    ).not.toBeNull();
  });

  it('shows each run with its status, a readable reason, its workspace and its PR links', async () => {
    pages.first?.items.push(
      eventRunFixture({
        id: 'run-reserved',
        status: 'FAILED',
        reasonCode: 'PROVISIONING_FAILED',
        result: null,
        workspaceId: null,
        workspaceState: 'RESERVED',
      })
    );
    render();
    await waitForCheck(() => expect(container.querySelector('[data-run-id]')).not.toBeNull());

    const finished = runArticle('run-pr');
    expect(finished.textContent).toContain('PR created');
    const workspace = finished.querySelector(
      'a[href="/projects/owner-slug/workspaces/workspace-pr"]'
    );
    expect(workspace?.textContent).toContain('Open workspace');
    const pr = finished.querySelector('a[href="https://github.com/example/repo/pull/42"]');
    expect(pr?.textContent).toContain('PR #42');
    expect(pr?.getAttribute('target')).toBe('_blank');

    const attention = runArticle('run-attention');
    expect(attention.textContent).toContain('Needs attention');
    expect(attention.textContent).toContain('The first message may have reached the agent');
    // The reason code stays available for support, behind its readable phrase.
    expect(attention.querySelector('[title="DELIVERY_UNCERTAIN"]')).not.toBeNull();
    expect(attention.querySelector('[data-slot="collapsible"]')?.textContent).toContain(
      'DELIVERY_UNCERTAIN'
    );

    const queued = runArticle('run-queued');
    expect(queued.textContent).toContain('Queued');
    expect(queued.textContent).toContain('Waiting for a free run slot');
    expect(queued.textContent).toContain('No workspace yet');

    const overflow = runArticle('run-overflow');
    expect(overflow.textContent).toContain('Cancelled');
    expect(overflow.textContent).toContain('Too many runs were already waiting');
    expect(overflow.textContent).toContain('No workspace was created');

    const timedOut = runArticle('run-setup-timeout');
    expect(timedOut.textContent).toContain('Failed');
    expect(timedOut.textContent).toContain('Workspace setup took too long');
    expect(timedOut.textContent).toContain('Workspace deleted');
    expect(timedOut.textContent).toContain('Run details expired');

    const completed = runArticle('run-completed');
    expect(completed.textContent).toContain('Completed');
    expect(completed.querySelector('a[href$="/workspaces/workspace-completed"]')).not.toBeNull();

    expect(runArticle('run-reserved').textContent).toContain('Workspace unavailable');
    const reserved = runArticle('run-reserved');
    expect(reserved.querySelector('a[href*="/workspaces/"]')).toBeNull();
    expect(
      reserved.querySelector('a[href="/projects/owner-slug/agents?view=events&eventId=event-pr"]')
    ).not.toBeNull();
    // Missing results are never presented as an empty or finished outcome.
    expect(container.textContent).not.toMatch(/no result|empty result/i);
  });

  it('explains runs that ended before their child workspaces had finished', async () => {
    pages.first?.items.push(
      eventRunFixture({
        id: 'run-child-hold',
        status: 'COMPLETED',
        reasonCode: 'CHILD_HOLD_EXPIRED',
      }),
      eventRunFixture({
        id: 'run-child-abandoned',
        status: 'PR_CREATED',
        reasonCode: 'ABANDONED_WITH_CHILD_WORK',
      })
    );
    render();
    await waitForCheck(() => expect(container.querySelector('[data-run-id]')).not.toBeNull());

    const expired = runArticle('run-child-hold');
    expect(expired.textContent).toContain("Child workspaces hadn't finished after 24 hours");
    expect(expired.textContent).not.toContain('Unrecognized reason');
    const abandoned = runArticle('run-child-abandoned');
    expect(abandoned.textContent).toContain(
      'Abandoned by a person before its child workspaces had finished'
    );
    expect(abandoned.textContent).not.toContain('Unrecognized reason');
  });

  it('requests the next cursor when loading more and appends that page', async () => {
    const [first, second, ...rest] = eventRunPageFixture();
    pages = {
      first: { items: [first!, second!], nextCursor: 'runs-page-2' },
      'runs-page-2': { items: rest, nextCursor: null },
    };
    render();
    await waitForCheck(() => expect(button('Load more runs')).toBeDefined());
    expect(container.querySelector('[data-run-id="run-pr"]')).toBeNull();

    await act(async () => button('Load more runs').click());
    await waitForCheck(() => expect(runArticle('run-pr')).toBeDefined());
    expect(requests.at(-1)).toEqual({
      projectId: 'owner',
      agentId: 'event-agent',
      cursor: 'runs-page-2',
      direction: 'forward',
    });
    expect(runArticle('run-queued')).toBeDefined();
    expect(container.textContent).not.toContain('Load more runs');
  });

  it('keeps cached runs with a retry notice when a refresh fails', async () => {
    render();
    await waitForCheck(() => expect(runArticle('run-pr')).toBeDefined());

    failure = 'Database is locked';
    await act(async () => {
      await queryClient.refetchQueries().catch(() => undefined);
    });
    await waitForCheck(() => expect(container.textContent).toContain("Couldn't refresh runs"));
    expect(container.textContent).toContain('Database is locked');
    expect(runArticle('run-pr')).toBeDefined();

    failure = null;
    await act(async () => button('Retry').click());
    await waitForCheck(() => expect(container.textContent).not.toContain("Couldn't refresh runs"));
    expect(runArticle('run-pr')).toBeDefined();
  });

  it('shows a load error without claiming the automation has no runs', async () => {
    failure = 'Database is locked';
    render();
    await waitForCheck(() => expect(container.textContent).toContain("Couldn't load runs"));
    expect(container.textContent).not.toContain('No runs yet');
  });

  it('shows an empty state once a successful read has no runs, and keeps it under a failed refresh', async () => {
    pages.first = { items: [], nextCursor: null };
    render();
    await waitForCheck(() => expect(container.textContent).toContain('No runs yet'));

    failure = 'Database is locked';
    await act(async () => {
      await queryClient.refetchQueries().catch(() => undefined);
    });
    await waitForCheck(() => expect(container.textContent).toContain("Couldn't refresh runs"));
    expect(container.textContent).toContain('No runs yet');
  });

  it('renders the run action slot for each run', async () => {
    render((run) => <button type="button">Inspect {run.id}</button>);
    await waitForCheck(() => expect(button('Inspect run-attention')).toBeDefined());
    expect(button('Inspect run-pr')).toBeDefined();
  });
});
