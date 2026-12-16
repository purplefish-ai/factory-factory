// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import { actFlushSync, waitForReact } from '@/test-utils/react-act';
import { createTestEventLog } from '@/test-utils/test-event-log';
import { AgentsDashboardShell } from './agents-dashboard-shell';
import {
  backendActivate,
  backendEnable,
  backendExpireActivation,
  backendPause,
  backendResetSource,
  eventAgentFixture,
  eventSummaryFixture,
  slackTriggerFixture,
} from './event-agent.test-support';
import { describeAutomationState } from './event-trigger-status';

it('keeps the project rail visible beside task errors and links explicit selections', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  const root = createRoot(container);
  actFlushSync(() =>
    root.render(
      <MemoryRouter>
        <AgentsDashboardShell
          projectSlug="project"
          agents={[
            {
              id: 'one',
              name: 'Review code',
              prompt: 'Review recent changes',
              cadence: 'DAILY',
              isEnabled: true,
              scheduledTime: null,
              timezone: null,
              nextRunAt: new Date(),
              lastRunAt: null,
            },
          ]}
          selectedAgentId="invalid"
          onCreate={vi.fn()}
        >
          <p role="alert">Automation not found</p>
        </AgentsDashboardShell>
      </MemoryRouter>
    )
  );
  expect(container.querySelector('nav[aria-label="Automations"]')).not.toBeNull();
  expect(container.querySelector('a[href="/projects/project/agents/one"]')?.textContent).toContain(
    'Review code'
  );
  expect(container.querySelector('a[aria-current="page"]')).toBeNull();
  // An active automation shows the shared success status dot beside "Active".
  const dot = container.querySelector('a[href="/projects/project/agents/one"] [data-status-tone]');
  expect(dot?.getAttribute('data-status-tone')).toBe('success');
  expect(dot?.nextElementSibling?.textContent).toBe('Active');
  expect(container.textContent).toContain('Automation not found');
  expect(container.querySelector('[role=combobox]')).toBeNull();
  actFlushSync(() => root.unmount());
});

it('groups both kinds and keeps event continuation inside the event section', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const scheduled = {
    id: 'same',
    name: 'Scheduled review',
    prompt: 'Review changes',
    cadence: 'DAILY' as const,
    isEnabled: true,
    scheduledTime: null,
    timezone: null,
    nextRunAt: new Date(),
    lastRunAt: null,
  };
  actFlushSync(() =>
    root.render(
      <MemoryRouter>
        <AgentsDashboardShell
          projectSlug="project"
          agents={[
            scheduled,
            {
              ...eventSummaryFixture(eventAgentFixture()),
              id: 'same',
              kind: 'event',
              name: 'Event review',
            },
          ]}
          selectedAgentId="same"
          selectedKind="event"
          onCreate={vi.fn()}
          continuation={<button type="button">Load more event-triggered automations</button>}
        >
          <p>Detail</p>
        </AgentsDashboardShell>
      </MemoryRouter>
    )
  );
  try {
    const scheduledSection = container.querySelector('section[aria-label="Scheduled"]');
    const eventSection = container.querySelector('section[aria-label="Event-triggered"]');
    expect(scheduledSection?.textContent).toContain('Scheduled review');
    expect(scheduledSection?.querySelector('[aria-current]')).toBeNull();
    expect(scheduledSection?.textContent).not.toContain('Load more event-triggered automations');
    expect(eventSection?.querySelector('[aria-current="page"]')?.textContent).toContain(
      'Event review'
    );
    expect(eventSection?.textContent).toContain('Load more event-triggered automations');
  } finally {
    actFlushSync(() => root.unmount());
  }
});

it.each([
  ['connected', undefined],
  ['disconnected', 'Connect Slack'],
  ['unavailable', 'Open integration settings'],
] as const)(
  'offers every type directly on first use with Slack %s',
  async (state, expectedLink) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const onCreate = vi.fn();
    actFlushSync(() =>
      root.render(
        <StoryTrpcProvider
          handlers={{
            'slack.list': () => {
              if (state === 'unavailable') {
                throw new Error('Could not fetch Slack connections');
              }
              return state === 'connected' ? [{ isEnabled: true, hasCredentials: true }] : [];
            },
          }}
        >
          <MemoryRouter>
            <AgentsDashboardShell
              projectSlug="project"
              agents={[]}
              showChoicesWhenEmpty
              onCreate={onCreate}
            >
              <p>Detail</p>
            </AgentsDashboardShell>
          </MemoryRouter>
        </StoryTrpcProvider>
      )
    );
    try {
      expect(container.querySelector('main h2')?.textContent).toBe('Create your first automation');
      expect(container.querySelector('[aria-haspopup="menu"]')).toBeNull();
      const buttons = [...container.querySelectorAll<HTMLButtonElement>('main button')];
      expect(buttons.map((el) => el.getAttribute('aria-label'))).toEqual([
        'Scheduled automation',
        'Event-triggered automation',
        'Slack reaction',
      ]);
      await waitForReact(() =>
        expect(container.querySelector('main [role="status"]')?.getAttribute('aria-busy')).toBe(
          'false'
        )
      );
      expect(container.querySelector('main a[href="/admin/integrations"]')?.textContent).toBe(
        expectedLink
      );
      if (state === 'unavailable') {
        expect(container.textContent).toContain('Couldn’t check Slack connections.');
      }
      for (const button of buttons) {
        actFlushSync(() => button.click());
      }
      expect(onCreate.mock.calls).toEqual([['scheduled'], ['event'], ['slack-reaction']]);
    } finally {
      actFlushSync(() => root.unmount());
    }
  }
);

it('offers the same explicit creation choices after the menu closes', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const opened = createTestEventLog<string>();
  const onCreate = vi.fn((kind: string) => {
    expect(document.querySelector('[role="menu"]')).toBeNull();
    opened.record(kind);
  });
  actFlushSync(() =>
    root.render(
      <MemoryRouter>
        <AgentsDashboardShell projectSlug="project" agents={[]} onCreate={onCreate}>
          <p>Detail</p>
        </AgentsDashboardShell>
      </MemoryRouter>
    )
  );
  try {
    const triggers = [...container.querySelectorAll('button')].filter(
      (button) => button.textContent === 'Create automation'
    );
    expect(triggers).toHaveLength(1);
    const kinds = ['scheduled', 'event', 'slack-reaction'];
    for (const [index, kind] of kinds.entries()) {
      const trigger = triggers[0]!;
      actFlushSync(() =>
        trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
      );
      const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      expect(items.map((item) => item.getAttribute('aria-label'))).toEqual([
        'Scheduled automation',
        'Event-triggered automation',
        'Slack reaction',
      ]);
      expect(items[0]?.textContent).toContain('first run starts shortly');
      expect(items[1]?.textContent).toContain('Starts paused');
      expect(items[2]?.textContent).toContain('verification');
      expect(onCreate).toHaveBeenCalledTimes(index);
      actFlushSync(() => items[index]?.click());
      await opened.waitForCount(index + 1);
      expect(onCreate).toHaveBeenLastCalledWith(kind);
    }
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
  }
});

it.each(['column', 'row'])('reveals a newly selected editor only in %s layout', (direction) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (selectedAgentId: string) =>
    actFlushSync(() =>
      root.render(
        <MemoryRouter>
          <AgentsDashboardShell
            projectSlug="project"
            selectedAgentId={selectedAgentId}
            agents={[]}
            onCreate={() => undefined}
          >
            <h2>Editor</h2>
          </AgentsDashboardShell>
        </MemoryRouter>
      )
    );
  try {
    render('one');
    const body = container.querySelector<HTMLElement>('[data-agents-layout]')!;
    body.style.flexDirection = direction;
    expect(scroll).not.toHaveBeenCalled();
    render('two');
    const editor = container.querySelector('main');
    expect(scroll.mock.calls.length).toBe(direction === 'column' ? 1 : 0);
    if (direction === 'column') {
      expect(document.activeElement).toBe(editor);
    } else {
      expect(document.activeElement).not.toBe(editor);
    }
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    if (original) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  }
});

it('waits for the loading rail before revealing route intent once, then preserves user scroll on refresh', () => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const render = (isLoading: boolean) =>
    actFlushSync(() =>
      root.render(
        <MemoryRouter>
          <AgentsDashboardShell
            projectSlug="project"
            selectedAgentId="one"
            revealEditorOnMount
            isLoading={isLoading}
            agents={[]}
            onCreate={() => undefined}
          >
            <h2>Editor</h2>
          </AgentsDashboardShell>
        </MemoryRouter>
      )
    );
  try {
    render(true);
    const body = container.querySelector<HTMLElement>('[data-agents-layout]')!;
    body.style.flexDirection = 'column';
    expect(scroll).not.toHaveBeenCalled();
    render(false);
    expect(scroll).toHaveBeenCalledTimes(1);
    render(true);
    render(false);
    expect(scroll).toHaveBeenCalledTimes(1);
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
    if (original) {
      Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  }
});

it('shows each event automation as Active, Starting or Paused from its triggers', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  const root = createRoot(container);
  const saved = eventAgentFixture();
  const enabled = backendEnable(saved);
  const listening = backendActivate(enabled);
  // A GitHub trigger listens while a Slack trigger still waits for its test message.
  const mixed = backendActivate(
    backendEnable({
      ...saved,
      configuredTriggers: [...saved.configuredTriggers, slackTriggerFixture()],
    })
  );
  const states = {
    'never-enabled': saved,
    starting: enabled,
    listening,
    mixed,
    paused: backendPause(listening),
    // The definition stays enabled while every trigger is paused.
    expired: backendExpireActivation(enabled),
    reset: backendResetSource(listening, 'github-connection', '2026-11-12T00:00:00.000Z'),
  };
  actFlushSync(() =>
    root.render(
      <MemoryRouter>
        <AgentsDashboardShell
          projectSlug="project"
          agents={Object.entries(states).map(([id, agent]) => ({
            ...eventSummaryFixture(agent),
            id,
            kind: 'event' as const,
          }))}
          onCreate={vi.fn()}
        >
          <p>Detail</p>
        </AgentsDashboardShell>
      </MemoryRouter>
    )
  );
  try {
    const label = (id: string) =>
      container
        .querySelector(`a[href$="/${id}?kind=event"]`)
        ?.textContent?.replace(saved.name, '')
        .replace('·Event-triggered', '');
    expect(Object.fromEntries(Object.keys(states).map((id) => [id, label(id)]))).toEqual({
      'never-enabled': 'Paused',
      starting: 'Starting',
      listening: 'Active',
      mixed: 'Active',
      paused: 'Paused',
      expired: 'Paused',
      reset: 'Paused',
    });
    // The rail applies the rule the detail header renders (describeAutomationState) to the
    // list's counts, so both read every backend state the same way.
    for (const [id, agent] of Object.entries(states)) {
      expect(label(id)).toBe(describeAutomationState(agent.configuredTriggers));
    }
    expect(states.expired.isEnabled).toBe(true);
    expect(states.reset.isEnabled).toBe(true);
    expect(container.textContent).not.toContain('Definition enabled');
  } finally {
    actFlushSync(() => root.unmount());
  }
});
