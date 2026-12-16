// @vitest-environment jsdom
import { focusManager } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router';
import { within } from 'storybook/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import {
  eventDetailInputSchema,
  type EventBatch,
  type EventDetail,
} from '@/shared/automation-event-history';
import { settle } from '@/test-utils/react-act';
import { eventEvaluationFixture, eventRunFixture } from './event-history.story-fixtures';
import { EventRunDetail } from './event-run-history';
import { ProjectEvents } from './project-events';

const opened = '2026-12-01T09:00:00.000Z';
const received = '2026-12-01T09:00:04.000Z';
const readyAt = '2026-12-01T09:00:19.000Z';
const opener = {
  id: 'opener',
  provider: 'SLACK',
  action: 'message',
  scopeId: 'C1',
  occurredAt: opened,
  observedAt: opened,
  sourceUrl: 'https://slack.com/archives/C1/p123',
} as const;
const reply = { ...opener, id: 'reply', observedAt: received, sourceUrl: null };
const collecting: EventBatch = {
  batchId: 'batch',
  agentId: 'event-agent',
  agentName: 'Support',
  role: 'CONTINUATION',
  status: 'COLLECTING',
  readyAt,
  lastReceivedAt: received,
  maximumWaitUntil: '2026-12-01T09:02:00.000Z',
  closedAt: null,
  closeReason: null,
  decision: null,
  members: [
    {
      ...reply,
      occurredAt: '2026-12-01T08:59:59.000Z',
      receivedAt: received,
      role: 'CONTINUATION',
      position: 2,
    },
    { ...opener, receivedAt: opened, role: 'TRIGGER', position: 1 },
  ],
};
const detail: EventDetail = { ...reply, batches: [collecting], decisions: [], nextCursor: null };
let root: Root;
let container: HTMLDivElement;
let screen: ReturnType<typeof within>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  container = document.createElement('div');
  document.body.append(container);
  screen = within(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  container.remove();
  vi.unstubAllGlobals();
});

async function render(
  read: (cursor: string | undefined, eventId: string) => EventDetail,
  path = '/projects/demo/agents?view=events&eventId=reply'
) {
  act(() =>
    root.render(
      <StoryTrpcProvider
        handlers={{
          'automation.listEvents': () => ({ items: [reply], nextCursor: null }),
          'automation.eventDetail': (input) => {
            const { cursor, eventId } = eventDetailInputSchema.strip().parse(input);
            return read(cursor, eventId);
          },
          'automation.runDetail': () => eventRunFixture({ eventId: opener.id }),
        }}
      >
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route
              path="/projects/demo/agents"
              element={<ProjectEvents projectId="demo-id" projectSlug="demo" />}
            />
            <Route
              path="/projects/demo/agents/event-agent"
              element={
                <EventRunDetail
                  projectId="demo-id"
                  projectSlug="demo"
                  agentId="event-agent"
                  runId="run-pr"
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </StoryTrpcProvider>
    )
  );
  await settle();
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

it('refreshes a visible group on page two every five seconds through sealing, retry and admission', async () => {
  let batch = collecting;
  let reads = 0;
  await render((cursor) => {
    if (cursor) {
      reads++;
      return { ...detail, batches: [batch] };
    }
    return {
      ...detail,
      batches: [],
      decisions: [
        {
          agentId: 'immediate',
          agentName: 'Immediate',
          triggerLabel: 'Immediate rule',
          evaluation: eventEvaluationFixture({
            id: 'other',
            eventId: 'reply',
            status: 'SKIPPED',
            reasonCode: 'TEXT_MISMATCH',
            explanation: null,
            runId: null,
          }),
        },
      ],
      nextCursor: 'more',
    };
  });
  await act(() => screen.getByText('Load more decisions').click());
  await settle();
  expect(container.textContent).toContain('Collecting');
  expect(container.textContent).toContain('Immediate');
  expect(container.textContent).toContain('Trigger: Immediate rule');
  expect(container.textContent).not.toContain('Matched');
  const members = screen.getAllByRole('listitem');
  expect(members[0]?.textContent).toMatch(/Continuation.*2/);
  expect(members[0]?.getAttribute('aria-current')).toBe('true');
  expect(members[0]?.classList.contains('aria-[current=true]:bg-muted/50')).toBe(true);
  expect(members[1]?.hasAttribute('aria-current')).toBe(false);
  expect(members[1]?.textContent).toMatch(/Opening.*1/);
  expect(container.querySelector('a[href*="eventId=opener"]')).not.toBeNull();
  expect(container.querySelector(`a[href="${opener.sourceUrl}"]`)).not.toBeNull();
  expect(container.querySelector(`time[datetime="${readyAt}"]`)).not.toBeNull();
  focusManager.setFocused(false);
  await advance(5000);
  expect(reads).toBe(1);
  focusManager.setFocused(true);
  const next = '2026-12-01T09:00:12.000Z';
  const deadline = '2026-12-01T09:00:27.000Z';
  batch = {
    ...batch,
    lastReceivedAt: next,
    readyAt: deadline,
    members: [
      ...batch.members,
      { ...reply, id: 'another', position: 3, role: 'CONTINUATION', receivedAt: next },
    ],
  };
  await advance(4999);
  expect(reads).toBe(1);
  await advance(1);
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  for (const time of [next, deadline, batch.maximumWaitUntil]) {
    expect(container.querySelector(`time[datetime="${time}"]`)).not.toBeNull();
  }
  batch = { ...batch, status: 'SEALED', closedAt: deadline, closeReason: 'QUIET' };
  await advance(5000);
  expect(container.textContent).toMatch(/quiet period/i);
  expect(container.textContent).toMatch(/decision pending/i);
  const decision = {
    agentId: batch.agentId,
    agentName: batch.agentName,
    triggerLabel: 'Thread rule',
    evaluation: eventEvaluationFixture({ eventId: opener.id }),
  };
  batch = {
    ...batch,
    decision: {
      ...decision,
      evaluation: eventEvaluationFixture({
        eventId: opener.id,
        status: 'ERROR',
        reasonCode: 'SEMANTIC_FILTER_TIMEOUT',
        explanation: null,
        nextAttemptAt: deadline,
        runId: null,
      }),
    },
  };
  await advance(5000);
  expect(container.textContent).toContain('Next attempt');
  expect(container.textContent).toContain('Trigger: Thread rule');
  batch = {
    ...batch,
    decision: {
      ...decision,
      evaluation: eventEvaluationFixture({ eventId: opener.id, runId: null }),
    },
  };
  await advance(5000);
  expect(container.textContent).toContain('Matched');
  expect(screen.queryByText('View run')).toBeNull();
  expect(container.textContent).toContain('Waiting for a run');
  batch = { ...batch, decision };
  await advance(5000);
  expect(screen.getByText('View run').getAttribute('href')).toBe(
    '/projects/demo/agents/event-agent?kind=event&runId=run-pr'
  );
  const settled = reads;
  await advance(20_000);
  expect(reads).toBe(settled);
});

it('stops refreshing cancelled groups and shows no pending decision or run', async () => {
  let reads = 0;
  await render(() => {
    reads++;
    return {
      ...detail,
      batches: [
        { ...collecting, status: 'CANCELLED', closeReason: 'CANCELLED', closedAt: received },
      ],
    };
  });
  expect(container.textContent).toContain('Cancelled');
  expect(container.textContent).not.toMatch(/Matched|Started|View run|pending/i);
  await advance(20_000);
  expect(reads).toBe(1);
});

it('follows the continuation to its run and returns to the opening event with all messages', async () => {
  await render((_, id) => ({
    ...detail,
    ...(id === opener.id ? opener : reply),
    batches: [
      {
        ...collecting,
        role: id === opener.id ? 'TRIGGER' : 'CONTINUATION',
        status: 'SEALED',
        closedAt: readyAt,
        closeReason: 'QUIET',
        decision: {
          agentId: collecting.agentId,
          agentName: collecting.agentName,
          evaluation: eventEvaluationFixture({ eventId: opener.id }),
        },
      },
    ],
  }));
  await act(() => screen.getByText('View run').click());
  await settle();
  expect(screen.getByText('View event').getAttribute('href')).toBe(
    '/projects/demo/agents?view=events&eventId=opener'
  );
  await act(() => screen.getByText('View event').click());
  await settle();
  expect(container.querySelector('li[aria-current]')?.textContent).toContain('Opening message');
  expect(container.querySelector('a[href*="eventId=reply"]')).not.toBeNull();
  expect(container.querySelectorAll('[data-evaluation-id]')).toHaveLength(1);
});

it('keeps Slack channel filters when following a continuation to its opener and returning to All events', async () => {
  await render(
    (_, id) =>
      id === opener.id
        ? { ...detail, ...opener, batches: [{ ...collecting, role: 'TRIGGER' }] }
        : detail,
    '/projects/demo/agents?view=events&provider=SLACK&channelId=C1'
  );
  await act(() => screen.getByRole('link', { name: /Channel C1/ }).click());
  await settle();
  await act(() => screen.getByRole('link', { name: /Opening message/ }).click());
  await settle();
  expect(container.querySelector('li[aria-current]')?.textContent).toContain('Opening message');
  await act(() => screen.getByText('All events').click());
  await settle();
  expect(screen.getByLabelText('Source').value).toBe('SLACK');
  expect(screen.getByLabelText('Channel ID').value).toBe('C1');
});
