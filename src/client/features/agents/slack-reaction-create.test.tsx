// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/data/trpc';
import { waitForReact } from '@/test-utils/react-act';
import {
  chooseAgentCreation,
  chooseFirstAutomation,
  renderEventCreationCancel,
} from './agent-menu.test-support';
import { AgentsPage } from './agents-page';
import { eventAgentFixture } from './event-agent.test-support';

const project = { id: 'owner', slug: 'owner', name: 'Project' };

function Harness() {
  const location = useLocation();
  return (
    <>
      <AgentsPage project={project} renderEventCreation={renderEventCreationCancel} />
      <output>
        {location.pathname}
        {location.search}
      </output>
    </>
  );
}

const toastError = vi.hoisted(() => vi.fn());
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError, success: toastSuccess } }));

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  toastError.mockClear();
  toastSuccess.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function render(create: (input: unknown) => { id: string } | Promise<{ id: string }>) {
  const handlers: Record<string, (input: unknown) => unknown> = {
    'periodicTask.list': () => [],
    'automation.list': () => ({ items: [], nextCursor: null }),
    'automation.get': () => ({
      ...eventAgentFixture(),
      projectId: project.id,
      id: 'created-reaction',
    }),
    'automation.runs': () => ({ items: [], nextCursor: null }),
    'slack.list': () => [
      {
        id: 'slack-connection',
        name: 'Slack workspace',
        workspaceId: 'T123',
        isEnabled: true,
        hasCredentials: true,
        hasAppToken: true,
        appId: 'A123',
      },
    ],
    'slack.channels': (input) =>
      z.object({ cursor: z.string().optional() }).parse(input).cursor
        ? { channels: [{ id: 'C456', name: 'bugs' }], nextCursor: null }
        : { channels: [{ id: 'C123', name: 'general' }], nextCursor: 'next' },
    'automation.createSlackReaction': create,
  };
  const client = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            void Promise.resolve()
              .then(() => {
                const handler = handlers[op.path];
                if (!handler) {
                  throw new Error(`Unexpected request ${op.path}`);
                }
                return handler(op.input);
              })
              .then((data) => {
                observer.next({ result: { data } });
                observer.complete();
              })
              .catch((error: unknown) => {
                observer.error(
                  TRPCClientError.from(error instanceof Error ? error : new Error('Request failed'))
                );
              });
          }),
    ],
  });
  await act(() =>
    root.render(
      <trpc.Provider client={client} queryClient={queryClient}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={['/projects/owner/agents']}>
            <Routes>
              <Route path="/projects/:slug/agents/:id?" element={<Harness />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </trpc.Provider>
    )
  );
}

async function fillReactionDraft(channelId: string) {
  await waitForReact(() =>
    expect(
      container.querySelector(`select[name="channelId"] option[value="${channelId}"]`)
    ).not.toBeNull()
  );
  const channel = container.querySelector<HTMLSelectElement>('select[name="channelId"]')!;
  const emoji = container.querySelector<HTMLInputElement>('input[name="emoji"]')!;
  const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!;
  await act(() => {
    channel.value = channelId;
    channel.dispatchEvent(new Event('change', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(emoji, ':mag:');
    emoji.dispatchEvent(new Event('input', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      prompt,
      'Investigate the report.'
    );
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return {
    channel,
    prompt,
    submit: container.querySelector<HTMLButtonElement>('button[type="submit"]')!,
  };
}

it('creates a paused Slack reaction directly and preserves the draft after a failed save', async () => {
  const create = vi
    .fn<(input: unknown) => { id: string }>()
    .mockImplementationOnce(() => {
      throw new Error('Slack channel is unavailable.');
    })
    .mockReturnValue({ id: 'created-reaction' });
  await render(create);
  await chooseFirstAutomation(container, 'slack-reaction');
  const moreChannels = () =>
    Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'More Slack channels'
    );
  await waitForReact(() => expect(moreChannels()).toBeDefined());
  await act(() => moreChannels()?.click());
  const { channel, prompt, submit } = await fillReactionDraft('C456');
  expect(prompt.required).toBe(true);
  await act(() => submit.click());
  await waitForReact(() =>
    expect(container.textContent).toContain('Slack channel is unavailable.')
  );
  expect(toastError).not.toHaveBeenCalled();
  expect(channel.value).toBe('C456');
  expect(prompt.value).toBe('Investigate the report.');
  await act(() => submit.click());
  await waitForReact(() =>
    expect(container.querySelector('output')?.textContent).toBe(
      '/projects/owner/agents/created-reaction?kind=event'
    )
  );
  expect(create).toHaveBeenLastCalledWith({
    projectId: 'owner',
    connectionId: 'slack-connection',
    channelId: 'C456',
    emoji: 'mag',
    prompt: 'Investigate the report.',
  });
});

it.each(['failure', 'success'] as const)(
  'reports %s after the reaction form closes',
  async (outcome) => {
    const pending = Promise.withResolvers<{ id: string }>();
    const create = vi.fn(() => pending.promise);
    await render(create);
    await chooseFirstAutomation(container, 'slack-reaction');
    const { submit } = await fillReactionDraft('C123');
    await act(() => submit.click());
    await waitForReact(() => expect(create).toHaveBeenCalledOnce());
    await chooseAgentCreation(container, 'event');
    expect(container.querySelector('textarea[name="prompt"]')).toBeNull();
    if (outcome === 'failure') {
      await act(() => pending.reject(new Error('Slack channel is unavailable.')));
      await waitForReact(() =>
        expect(toastError.mock.calls.map(([message]) => message)).toEqual([
          "Couldn't create Slack reaction automation. Slack channel is unavailable.",
        ])
      );
    } else {
      await act(() => pending.resolve({ id: 'created-reaction' }));
      await waitForReact(() =>
        expect(toastSuccess.mock.calls.map(([message]) => message)).toEqual([
          'Slack reaction automation created. Enable it from Automations.',
        ])
      );
    }
    expect(container.querySelector('output')?.textContent).toBe('/projects/owner/agents');
  }
);
