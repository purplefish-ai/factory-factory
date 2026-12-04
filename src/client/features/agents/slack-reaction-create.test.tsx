// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { observable } from '@trpc/server/observable';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { trpc } from '@/client/lib/trpc';
import { waitForReact } from '@/test-utils/react-act';
import { chooseAgentCreation, renderEventCreationCancel } from './agent-menu.test-support';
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

it('creates a paused Slack reaction directly and preserves the draft after a failed save', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const create = vi
    .fn<(input: unknown) => { id: string }>()
    .mockImplementationOnce(() => {
      throw new Error('Slack channel is unavailable.');
    })
    .mockReturnValue({ id: 'created-reaction' });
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
            try {
              const handler = handlers[op.path];
              if (!handler) {
                throw new Error(`Unexpected request ${op.path}`);
              }
              observer.next({ result: { data: handler(op.input) } });
              observer.complete();
            } catch (error) {
              observer.error(
                TRPCClientError.from(error instanceof Error ? error : new Error('Request failed'))
              );
            }
          }),
    ],
  });
  try {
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
    await chooseAgentCreation(container, 'slack-reaction');
    const moreChannels = () =>
      Array.from(container.querySelectorAll('button')).find(
        (button) => button.textContent === 'More Slack channels'
      );
    await waitForReact(() => expect(moreChannels()).toBeDefined());
    await act(() => moreChannels()?.click());
    await waitForReact(() =>
      expect(
        container.querySelector('select[name="channelId"] option[value="C456"]')
      ).not.toBeNull()
    );
    const channel = container.querySelector<HTMLSelectElement>('select[name="channelId"]')!;
    const emoji = container.querySelector<HTMLInputElement>('input[name="emoji"]')!;
    const prompt = container.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')!;
    await act(() => {
      channel.value = 'C456';
      channel.dispatchEvent(new Event('change', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
        emoji,
        ':mag:'
      );
      emoji.dispatchEvent(new Event('input', { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        prompt,
        'Investigate the report.'
      );
      prompt.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = container.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(() => submit.click());
    await waitForReact(() =>
      expect(container.textContent).toContain('Slack channel is unavailable.')
    );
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
  } finally {
    await act(() => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  }
});
