// @vitest-environment jsdom
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { StoryTrpcProvider } from '@/client/testing/storybook-trpc';
import { actFlushSync } from '@/test-utils/react-act';
import meta from './agents-dashboard.stories';
import type { EventStoryState } from './event-dashboard-story';

it('resets the visual session and form when Storybook Controls change the state argument', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const Dashboard = meta.component;
  const render = (state: 'create' | 'edit' | 'loading' | 'populated') =>
    actFlushSync(() =>
      root.render(
        <MemoryRouter>
          <Dashboard state={state} />
        </MemoryRouter>
      )
    );
  try {
    render('create');
    expect(container.querySelector('main h2')?.textContent).toBe('Create automation');
    expect(container.querySelector('main')?.textContent).not.toContain('Factory Factory');
    const draftName = container.querySelector<HTMLInputElement>('input[name="name"]');
    const draftInstructions = container.querySelector<HTMLTextAreaElement>('textarea');
    if (!(draftName && draftInstructions)) {
      throw new Error('Expected the Create story form fields');
    }
    actFlushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        draftName,
        'Unsaved creation name'
      );
      draftName.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        draftInstructions,
        'Unsaved creation instructions'
      );
      draftInstructions.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(draftName.value).toBe('Unsaved creation name');
    expect(draftInstructions.value).toBe('Unsaved creation instructions');
    render('edit');
    expect(container.querySelector('main h2')?.textContent).toBe('Edit automation');
    expect(container.querySelector<HTMLInputElement>('input[name="name"]')?.value).toBe(
      'Review recent changes'
    );
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toContain(
      'Review the changes merged in the last day.'
    );
    expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).not.toContain(
      'Unsaved creation instructions'
    );
    render('loading');
    expect(container.textContent).toContain('Loading automation');
    expect(container.querySelector('form')).toBeNull();
    render('populated');
    expect(container.querySelector('main h2')?.textContent).toBe('Review recent changes');
    expect(container.querySelector('main')?.textContent).not.toContain('Factory Factory');
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
  }
});

it.each<EventStoryState>([
  'event',
  'event-edit',
  'event-unknown',
  'event-replacement',
  'event-null',
  'event-health-error',
  'event-health-catching-up',
  'event-preview-unsupported',
  'event-preview-unavailable',
  'event-conflict',
])('renders the actual saved event story %s with typed event links', (state) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  const root = createRoot(container);
  const Dashboard = meta.component;
  // Storybook's global decorator supplies the same tRPC provider; the saved
  // detail's Enable, Pause and Reset source controls need it.
  actFlushSync(() =>
    root.render(
      <StoryTrpcProvider>
        <MemoryRouter>
          <Dashboard state={state} />
        </MemoryRouter>
      </StoryTrpcProvider>
    )
  );
  try {
    expect(
      container.querySelector('a[href$="event-agent?kind=event"][aria-current="page"]')
    ).not.toBeNull();
    expect(container.querySelector('main')?.textContent).not.toContain('Run history');
    if (state === 'event-replacement') {
      expect(
        container.querySelector<HTMLTextAreaElement>(
          'textarea[aria-label="Full saved specification JSON"]'
        )?.value
      ).toBe('');
    }
    if (state === 'event-preview-unsupported') {
      expect(container.querySelector('main')?.textContent).toContain('UNSUPPORTED');
    }
    if (state === 'event-preview-unavailable') {
      expect(container.querySelector('main')?.textContent).toContain('UNAVAILABLE');
    }
    if (state === 'event-conflict') {
      expect(container.querySelector('main')?.textContent).toContain('original save token');
    }
  } finally {
    actFlushSync(() => root.unmount());
  }
});
