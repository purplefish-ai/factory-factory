// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { observable } from '@trpc/server/observable';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import { dispatchSubagentChange } from '@/client/lib/subagent-events';
import { settle } from '@/test-utils/react-act';
import { createLiveSubagentStore, type LiveSubagentStore } from './live-subagent-store';
import { LiveSubagentsProvider, useLiveSubagent } from './live-subagents-provider';
import type { SubagentListItem, SubagentSelection } from './types';

const running: SubagentListItem = {
  id: 'child-1',
  name: 'Security review',
  status: 'running',
  createdAt: '2026-08-10T10:00:00.000Z',
  updatedAt: '2026-08-10T10:01:00.000Z',
  completedAt: null,
  latestActivity: 'Inspecting auth',
  resultPreview: null,
};
const stored: SubagentSelection = {
  parentSessionId: 'session-1',
  parentSessionName: 'Chat 1',
  subagent: running,
};

function Reader({ name, selection }: { name: string; selection: SubagentSelection }) {
  const { selection: live, iconIndex } = useLiveSubagent(selection);
  return (
    <output data-reader={name}>
      {live.subagent.name}:{live.subagent.status}:{iconIndex}
    </output>
  );
}

describe('LiveSubagentsProvider', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;
  let store: LiveSubagentStore;
  let serverSubagents: SubagentListItem[];
  let listRequests: number;

  const client = trpc.createClient({
    links: [
      () => (operation) =>
        observable((observer) => {
          if (operation.op.path === 'session.listSubagents') {
            listRequests += 1;
            observer.next({
              result: {
                data: { supported: true, subagents: serverSubagents, nextCursor: null },
              },
            });
          }
          observer.complete();
        }),
    ],
  });

  function render(selections: SubagentSelection[]) {
    return act(async () =>
      root.render(
        <trpc.Provider client={client} queryClient={queryClient}>
          <QueryClientProvider client={queryClient}>
            <LiveSubagentsProvider store={store} selections={selections}>
              <Reader name="tab" selection={stored} />
              <Reader name="view" selection={stored} />
            </LiveSubagentsProvider>
          </QueryClientProvider>
        </trpc.Provider>
      )
    );
  }

  function read(name: string) {
    return container.querySelector(`[data-reader="${name}"]`)?.textContent;
  }

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
    });
    store = createLiveSubagentStore();
    serverSubagents = [
      { ...running, id: 'earlier-child', createdAt: '2026-08-10T09:00:00.000Z' },
      running,
    ];
    listRequests = 0;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    container.remove();
    vi.unstubAllGlobals();
  });

  it('gives every reader of a selection the same live summary from one list subscription', async () => {
    await render([stored]);
    await settle();

    expect(read('tab')).toBe('Security review:running:1');
    expect(read('view')).toBe('Security review:running:1');
    expect(listRequests).toBe(1);

    const listener = vi.fn();
    store.subscribe(listener);
    serverSubagents = [
      serverSubagents[0] as SubagentListItem,
      {
        ...running,
        name: 'Completed security review',
        status: 'completed',
        updatedAt: '2026-08-10T10:05:00.000Z',
        completedAt: '2026-08-10T10:05:00.000Z',
      },
    ];
    await act(async () =>
      dispatchSubagentChange({ sessionId: 'session-1', subagentId: 'child-1', change: 'completed' })
    );
    await settle();

    expect(read('tab')).toBe('Completed security review:completed:1');
    expect(read('view')).toBe('Completed security review:completed:1');
    expect(listRequests).toBe(2);
    expect(listener).toHaveBeenCalledOnce();
    expect(store.get(stored)?.selection.subagent.status).toBe('completed');
  });

  it('drops a closed selection and leaves readers outside a provider on the stored summary', async () => {
    await render([stored]);
    await settle();
    expect(store.get(stored)).toBeDefined();

    await render([]);
    expect(store.get(stored)).toBeUndefined();
    expect(read('tab')).toBe('Security review:running:0');

    await act(async () => root.render(<Reader name="standalone" selection={stored} />));
    expect(read('standalone')).toBe('Security review:running:0');
  });
});
