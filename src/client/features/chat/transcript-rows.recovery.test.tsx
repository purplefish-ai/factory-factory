// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createUserMessage } from '@/lib/claude.fixture';
import type { TranscriptDisplayProps } from './transcript-display.types';
import { TranscriptRenderingFixture } from './transcript-rendering.test-harness';

function createHarness(overrides: Partial<TranscriptDisplayProps>) {
  const container = document.createElement('div');
  const root = createRoot(container);
  flushSync(() =>
    root.render(
      <TranscriptRenderingFixture
        messages={[]}
        running={false}
        startingSession={false}
        loadingSession={false}
        {...overrides}
      />
    )
  );
  return { container, cleanup: () => flushSync(() => root.unmount()) };
}

it('keeps a sub-agent timeline load error visible and offers retry without messages', () => {
  const onRetry = vi.fn();
  const message = 'Some subagent activity could not be loaded.';
  const harness = createHarness({ subagentTimelineError: { message, onRetry } });
  try {
    expect(harness.container.querySelector('[role="status"]')?.textContent).toContain(message);
    expect(harness.container.textContent).not.toContain('Ready to start');
    const retry = Array.from(harness.container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Retry'
    );
    expect(retry).toBeDefined();
    flushSync(() => retry?.click());
    expect(onRetry).toHaveBeenCalledOnce();
  } finally {
    harness.cleanup();
  }
});

it('keeps inline tasks visible alongside sub-agent history recovery', () => {
  const message = 'Some subagent activity could not be loaded.';
  const harness = createHarness({
    acpPlan: {
      entries: [{ content: 'Verify recovery', status: 'in_progress', priority: 'high' }],
      updatedAt: '2026-10-30T12:00:00Z',
    },
    subagentTimelineError: { message, onRetry: vi.fn() },
  });
  try {
    expect(harness.container.textContent).toContain(message);
    expect(harness.container.querySelector('[aria-label="Tasks"]')?.textContent).toContain(
      'Verify recovery'
    );
    const status = harness.container.querySelector('[role="status"]');
    const tasks = harness.container.querySelector('[aria-label="Tasks"]');
    expect(status?.nextElementSibling).toBe(tasks);
  } finally {
    harness.cleanup();
  }
});

it.each([
  ['retrying', 'Retrying delivery…'],
  ['recovered', 'Message sent'],
] as const)('shows only the %s delivery status on an empty transcript', (state, label) => {
  const harness = createHarness({
    promptReview: {
      attempts: [],
      missing: [],
      hold: null,
      busy: false,
      decide: vi.fn(),
      discard: vi.fn(),
      replace: vi.fn(),
      failure: {
        messageId: 'first',
        code: 'startup',
        count: 1,
        state,
        firstAt: '2026-12-17T12:00:00Z',
        lastAt: '2026-12-17T12:00:00Z',
      },
    },
  });
  try {
    expect(harness.container.textContent).toContain(label);
    expect(harness.container.textContent).not.toContain('Ready to start');
  } finally {
    harness.cleanup();
  }
});

it('shows the duplicate warning and sends the displayed attempt revision', () => {
  const attempt = {
    id: 'a',
    revision: 14,
    messageIds: ['input'],
    text: 'Run migration',
    canResolve: true,
  };
  const decide = vi.fn();
  const harness = createHarness({
    promptReview: {
      attempts: [attempt],
      hold: 'Waiting for review',
      missing: [],
      busy: false,
      decide,
      replace: vi.fn(),
      discard: vi.fn(),
    },
  });
  try {
    const text = harness.container.textContent;
    expect(text).toContain('Delivery unknown');
    expect(text).toContain('Run migration');
    expect(text).toContain('Continue without resending');
    expect(text).toMatch(/duplicate/i);
    const resend = Array.from(harness.container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Send again'
    );
    resend?.click();
    expect(decide).toHaveBeenCalledExactlyOnceWith(attempt, 'resend');
  } finally {
    harness.cleanup();
  }
});

it('keeps delivery review after the error and ahead of the follow-up it blocks', () => {
  const first = createUserMessage('Run migration', 1);
  const next = createUserMessage('Check results', 3);
  const harness = createHarness({
    messages: [
      first,
      {
        id: 'error',
        source: 'agent',
        order: 2,
        timestamp: first.timestamp,
        message: {
          type: 'session_lifecycle',
          lifecycle: {
            eventId: 'error',
            kind: 'SESSION_STOPPED',
            reason: 'UNEXPECTED_EXIT',
            message: 'Connection lost',
            timestamp: first.timestamp,
          },
        },
      },
      next,
    ],
    queuedMessageIds: new Set([next.id]),
    promptReview: {
      attempts: [
        { id: 'a', revision: 0, messageIds: [first.id], text: first.text!, canResolve: true },
      ],
      hold: null,
      missing: [],
      busy: false,
      decide: vi.fn(),
      replace: vi.fn(),
      discard: vi.fn(),
    },
  });
  try {
    expect(harness.container.textContent).toMatch(
      /Run migration.*Connection lost.*Delivery unknown.*Later messages are paused.*Continue without resending.*Check results/s
    );
    expect(harness.container.querySelectorAll('[aria-label="Message delivery"]')).toHaveLength(1);
  } finally {
    harness.cleanup();
  }
});

it('offers to complete an interrupted stop without resending cancelled messages', () => {
  const resume = vi.fn();
  const harness = createHarness({
    promptReview: {
      attempts: [],
      missing: [],
      hold: 'interrupted-stop',
      resume,
      busy: false,
      decide: vi.fn(),
      replace: vi.fn(),
      discard: vi.fn(),
    },
  });
  try {
    const button = Array.from(harness.container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Finish stop'
    );
    button?.click();
    expect(resume).toHaveBeenCalledOnce();
    expect(harness.container.textContent).toContain('cancelled');
  } finally {
    harness.cleanup();
  }
});
