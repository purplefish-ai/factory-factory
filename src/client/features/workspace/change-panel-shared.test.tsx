// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ChangeListEntry, ChangeTreeView } from './change-panel-shared';

const mocks = vi.hoisted(() => {
  const listed = {
    entries: [{ name: 'a.ts', path: 'myfolder/a.ts', type: 'file' as const }],
  };
  const refetch = vi.fn();
  return {
    listed,
    refetch,
    listFilesUseQuery: vi.fn(
      (): {
        data: typeof listed | undefined;
        error: { message: string } | null;
        isFetching?: boolean;
        refetch: typeof refetch;
      } => ({ data: listed, error: null, refetch })
    ),
  };
});

vi.mock('@phosphor-icons/react/dist/csr/CaretDown', () => ({ CaretDownIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/CaretRight', () => ({ CaretRightIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/FileCode', () => ({ FileCodeIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/FileDashed', () => ({ FileDashedIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/FileMinus', () => ({ FileMinusIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/FilePlus', () => ({ FilePlusIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/Folder', () => ({ FolderIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/SpinnerGap', () => ({ SpinnerGapIcon: () => null }));
vi.mock('@phosphor-icons/react/dist/csr/WarningCircle', () => ({ WarningCircleIcon: () => null }));

vi.mock('@/client/data/trpc', () => ({
  trpc: {
    workspace: {
      listFiles: {
        useQuery: mocks.listFilesUseQuery,
      },
    },
  },
}));

afterEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
  mocks.listFilesUseQuery.mockReturnValue({
    data: mocks.listed,
    error: null,
    refetch: mocks.refetch,
  });
});

describe('ChangeTreeView', () => {
  it('exposes folder expansion and preserves file selection through the shared rows', () => {
    const onFileClick = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() => {
        root.render(
          createElement(ChangeTreeView, {
            entries: [{ path: 'src/app.ts', kind: 'modified', statusCode: 'M' }],
            onFileClick,
          })
        );
      });
      const folder = container.querySelector<HTMLButtonElement>('button[title="src"]');
      expect(folder?.getAttribute('aria-expanded')).toBe('true');
      flushSync(() => folder?.click());
      expect(folder?.getAttribute('aria-expanded')).toBe('false');
      expect(container.textContent).not.toContain('app.ts');
      flushSync(() => folder?.click());
      container.querySelector<HTMLButtonElement>('button[title="Modified: src/app.ts"]')?.click();
      expect(onFileClick).toHaveBeenCalledWith('src/app.ts');
    } finally {
      root.unmount();
    }
  });

  it('explains new files instead of showing an ambiguous question mark', () => {
    const onFileClick = vi.fn();
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(
          createElement(ChangeTreeView, {
            entries: [{ path: 'new.ts', kind: 'untracked', statusCode: '?' }],
            onFileClick,
          })
        )
      );
      const badge = container.querySelector('[title="Untracked: not staged"]');
      expect(badge?.textContent).toBe('New');
      expect(container.textContent).not.toContain('?');
      container.querySelector('button')?.click();
      expect(onFileClick).toHaveBeenCalledWith('new.ts');
    } finally {
      root.unmount();
    }
  });

  it('uses inferred children instead of fetching contents for a git-reported directory', () => {
    const entries: ChangeListEntry[] = [
      { path: 'myfolder/', kind: 'untracked', statusCode: '?' },
      { path: 'myfolder/a.ts', kind: 'modified', statusCode: 'M' },
    ];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(ChangeTreeView, {
          entries,
          onFileClick: vi.fn(),
          workspaceId: 'workspace-1',
        })
      );
    });

    expect(mocks.listFilesUseQuery).not.toHaveBeenCalled();
    expect(
      Array.from(container.querySelectorAll('button')).filter((button) =>
        button.textContent?.includes('a.ts')
      )
    ).toHaveLength(1);

    root.unmount();
  });

  function renderUntrackedDirectory() {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => {
      root.render(
        createElement(ChangeTreeView, {
          entries: [{ path: 'myfolder/', kind: 'untracked', statusCode: '?' }],
          onFileClick: vi.fn(),
          workspaceId: 'workspace-1',
        })
      );
    });
    return { container, unmount: () => root.unmount() };
  }

  it('offers Retry when an untracked directory cannot be read', () => {
    mocks.listFilesUseQuery.mockReturnValue({
      data: undefined,
      error: { message: 'EACCES' },
      refetch: mocks.refetch,
    });
    const { container, unmount } = renderUntrackedDirectory();

    expect(container.textContent).toContain("Couldn't load directory contents");
    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Retry'
    );
    flushSync(() => retry?.click());
    expect(mocks.refetch).toHaveBeenCalledOnce();
    unmount();
  });

  it('shows a directory retry in flight', () => {
    mocks.listFilesUseQuery.mockReturnValue({
      data: undefined,
      error: { message: 'EACCES' },
      isFetching: true,
      refetch: mocks.refetch,
    });
    const { container, unmount } = renderUntrackedDirectory();

    const retry = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Retrying…'
    );
    expect(retry?.disabled).toBe(true);
    unmount();
  });

  it('keeps listed directory contents when a later read fails', () => {
    mocks.listFilesUseQuery.mockReturnValue({
      data: mocks.listed,
      error: { message: 'EACCES' },
      refetch: mocks.refetch,
    });
    const { container, unmount } = renderUntrackedDirectory();

    expect(container.textContent).toContain("Couldn't refresh directory contents");
    expect(container.textContent).toContain('a.ts');
    unmount();
  });
});
