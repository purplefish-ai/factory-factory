// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { observable } from '@trpc/server/observable';
import { createRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { trpc } from '@/client/data/trpc';
import { useFileMentions } from './use-file-mentions';

it.each(['workspace', 'project'])(
  'limits %s mention reads and detaches old filters and scopes',
  async (kind) => {
    vi.useFakeTimers();
    const requests: Array<{
      path: string;
      input: unknown;
      signal?: AbortSignal | null;
      finish: (file: string) => void;
    }> = [];
    const client = trpc.createClient({
      links: [
        () =>
          ({ op }) =>
            observable((observer) => {
              requests.push({
                path: op.path,
                input: op.input,
                signal: op.signal,
                finish: (file) => {
                  observer.next({ result: { data: { files: [file] } } });
                  observer.complete();
                },
              });
            }),
      ],
    });
    const queryClient = new QueryClient();
    const root = createRoot(document.createElement('div'));
    const inputRef = createRef<HTMLTextAreaElement>();
    let menu!: ReturnType<typeof useFileMentions>;
    function Project({ id }: { id: string }) {
      menu = useFileMentions({
        inputRef,
        fileQuery: trpc.project.listAllFiles,
        scope: { projectId: id },
        scopeReady: true,
      });
      return <textarea ref={inputRef} />;
    }
    function Workspace({ id }: { id: string }) {
      menu = useFileMentions({
        inputRef,
        fileQuery: trpc.workspace.listAllFiles,
        scope: { workspaceId: id },
        scopeReady: true,
      });
      return <textarea ref={inputRef} />;
    }
    const Harness = kind === 'workspace' ? Workspace : Project;
    const mount = (id: string) =>
      flushSync(() =>
        root.render(
          <trpc.Provider client={client} queryClient={queryClient}>
            <QueryClientProvider client={queryClient}>
              <Harness id={id} />
            </QueryClientProvider>
          </trpc.Provider>
        )
      );
    const type = (text: string) => {
      const el = inputRef.current;
      if (!el) {
        throw new Error('missing textarea');
      }
      el.value = text;
      el.setSelectionRange(text.length, text.length);
      flushSync(() => menu.detectFileMention(text));
    };
    try {
      mount('first');
      const text = '@src/main';
      for (let i = 1; i <= text.length; i++) {
        type(text.slice(0, i));
        flushSync(() => vi.advanceTimersByTime(30));
      }
      expect(requests).toHaveLength(1);
      expect(requests[0]?.signal?.aborted).toBe(true);
      flushSync(() => vi.advanceTimersByTime(70));
      expect(requests.map((r) => r.input)).toEqual(
        ['', 'src/main'].map((query) => ({ [`${kind}Id`]: 'first', limit: 50, query }))
      );
      expect(requests[1]?.path).toBe(`${kind}.listAllFiles`);
      mount('second');
      expect(requests[1]?.signal?.aborted).toBe(true);
      expect(requests).toHaveLength(3);
      requests[2]?.finish('current.ts');
      requests[1]?.finish('stale.ts');
      await vi.advanceTimersByTimeAsync(10);
      expect(menu.files).toEqual(['current.ts']);
      type('@src/mai');
      expect(menu.files).toEqual([]);
      type('@src/main');
      expect(menu.files).toEqual(['current.ts']);
      expect(requests).toHaveLength(3);
      type('@');
      expect(requests).toHaveLength(4);
      flushSync(() => menu.handleFileMentionMenuClose());
      expect(requests[3]?.signal?.aborted).toBe(true);
    } finally {
      root.unmount();
      queryClient.clear();
      vi.useRealTimers();
    }
  }
);
