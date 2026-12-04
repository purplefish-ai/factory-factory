// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { observable } from '@trpc/server/observable';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { patchCachedProject, useProjectList } from '@/client/data/project-queries';
import { trpc } from '@/client/data/trpc';

type Utils = ReturnType<typeof trpc.useUtils>;

const VARIANTS = {
  active: { isArchived: false },
  archived: { isArchived: true },
  boardCounts: { isArchived: false, includeBoardCounts: true },
} as const;

function ProjectListProbe({ name }: { name: keyof typeof VARIANTS }) {
  const { data } = useProjectList(VARIANTS[name]);
  return (
    <p>
      {name}: {data?.map((project) => `${project.id}=${project.issueProvider}`).join(',') ?? '…'}
    </p>
  );
}

function UtilsProbe({ onUtils }: { onUtils: (utils: Utils) => void }) {
  onUtils(trpc.useUtils());
  return null;
}

it('patches one project in every cached project list variant', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = trpc.createClient({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            const rows = JSON.stringify(op.input).includes('"isArchived":true')
              ? [{ id: 'old', issueProvider: 'GITHUB' }]
              : [
                  { id: 'target', issueProvider: 'GITHUB' },
                  { id: 'other', issueProvider: 'GITHUB' },
                ];
            observer.next({ result: { data: rows } });
            observer.complete();
          }),
    ],
  });
  let utils: Utils | undefined;
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  try {
    await act(() =>
      root.render(
        <trpc.Provider client={api} queryClient={client}>
          <QueryClientProvider client={client}>
            <UtilsProbe
              onUtils={(value) => {
                utils = value;
              }}
            />
            <ProjectListProbe name="active" />
            <ProjectListProbe name="archived" />
            <ProjectListProbe name="boardCounts" />
          </QueryClientProvider>
        </trpc.Provider>
      )
    );
    await act(async () => {
      await vi.waitFor(() => expect(element.textContent).not.toContain('…'));
    });

    await act(async () => {
      if (utils) {
        patchCachedProject(utils, 'target', { issueProvider: 'LINEAR' });
      }
      await vi.waitFor(() =>
        expect([...element.querySelectorAll('p')].map((row) => row.textContent)).toEqual([
          'active: target=LINEAR,other=GITHUB',
          'archived: old=GITHUB',
          'boardCounts: target=LINEAR,other=GITHUB',
        ])
      );
    });
  } finally {
    await act(() => root.unmount());
    client.clear();
    element.remove();
    vi.unstubAllGlobals();
  }
});
