// @vitest-environment jsdom

import { vi } from 'vitest';
// Mock Prisma client to avoid node: module imports in jsdom - must be before imports
import { actFlushSync } from '@/test-utils/react-act';

vi.mock('@/shared/core', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    SessionStatus: {
      IDLE: 'IDLE',
      RUNNING: 'RUNNING',
      ERROR: 'ERROR',
      STOPPED: 'STOPPED',
    },
  };
});

import { createElement, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import {
  FileMentionPalette,
  type FileMentionPaletteHandle,
  SlashCommandPalette,
  type SlashCommandPaletteHandle,
} from '@/client/features/composer';
import type { CommandInfo } from '@/lib/chat-protocol';
import { SessionStatus } from '@/shared/core';
import { type SessionData, SessionTabBar } from './session-tab-bar';

function makeSession(id: string, createdAt: string): SessionData {
  return {
    id,
    status: SessionStatus.IDLE,
    name: null,
    createdAt: new Date(createdAt),
  };
}

function defineReadonlyLayout(
  element: HTMLElement,
  values: { scrollLeft: number; clientWidth: number; scrollWidth: number }
): void {
  Object.defineProperty(element, 'scrollLeft', {
    configurable: true,
    writable: true,
    value: values.scrollLeft,
  });
  Object.defineProperty(element, 'clientWidth', {
    configurable: true,
    value: values.clientWidth,
  });
  Object.defineProperty(element, 'scrollWidth', {
    configurable: true,
    value: values.scrollWidth,
  });
}

function renderInDom(render: (root: Root, container: HTMLDivElement) => void): () => void {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  render(root, container);
  return () => {
    actFlushSync(() => root.unmount());
    container.remove();
  };
}

afterEach(() => {
  document.body.innerHTML = '';
});

if (!('ResizeObserver' in globalThis)) {
  class ResizeObserverMock {
    observe() {
      // no-op for jsdom
    }
    unobserve() {
      // no-op for jsdom
    }
    disconnect() {
      // no-op for jsdom
    }
  }
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    writable: true,
    value: ResizeObserverMock,
  });
}

Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
  configurable: true,
  writable: true,
  value: () => {
    // no-op for jsdom
  },
});

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  writable: true,
  value: true,
});

describe('session-tab-bar regression coverage', () => {
  it('recomputes overflow arrows when session count changes', () => {
    const cleanup = renderInDom((root, container) => {
      const onSelectSession = vi.fn();
      const onCreateSession = vi.fn();
      const onCloseSession = vi.fn();

      actFlushSync(() => {
        root.render(
          createElement(SessionTabBar, {
            sessions: [makeSession('s1', '2026-01-01T00:00:00Z')],
            currentSessionId: 's1',
            onSelectSession,
            onCreateSession,
            onCloseSession,
          })
        );
      });

      const tablist = container.querySelector('[role="tablist"]');
      expect(tablist).not.toBeNull();
      defineReadonlyLayout(tablist as HTMLElement, {
        scrollLeft: 0,
        clientWidth: 100,
        scrollWidth: 100,
      });

      actFlushSync(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(container.querySelector('[aria-label="Scroll session tabs right"]')).toBeNull();

      defineReadonlyLayout(tablist as HTMLElement, {
        scrollLeft: 0,
        clientWidth: 100,
        scrollWidth: 300,
      });
      actFlushSync(() => {
        root.render(
          createElement(SessionTabBar, {
            sessions: [
              makeSession('s1', '2026-01-01T00:00:00Z'),
              makeSession('s2', '2026-01-01T00:02:00Z'),
              makeSession('s3', '2026-01-01T00:03:00Z'),
            ],
            currentSessionId: 's1',
            onSelectSession,
            onCreateSession,
            onCloseSession,
          })
        );
      });

      expect(container.querySelector('[aria-label="Scroll session tabs right"]')).not.toBeNull();
    });

    cleanup();
  });
});

describe('slash-command-palette regression coverage', () => {
  it.each(['Enter', 'Tab'] as const)(
    'resets selected command when reopened with an unchanged filter before %s',
    (selectionKey) => {
      const commands: CommandInfo[] = [
        { name: 'alpha', description: 'First' },
        { name: 'beta', description: 'Second' },
        { name: 'gamma', description: 'Third' },
        { name: 'delta', description: 'Fourth' },
        { name: 'epsilon', description: 'Fifth' },
      ];

      const onSelect = vi.fn();
      const onOpenChange = vi.fn();
      const anchorEl = document.createElement('div');
      document.body.appendChild(anchorEl);
      const anchorRef = { current: anchorEl };
      const paletteRef = createRef<SlashCommandPaletteHandle>();

      const cleanup = renderInDom((root) => {
        actFlushSync(() => {
          root.render(
            createElement(SlashCommandPalette, {
              commands,
              open: true,
              onOpenChange,
              onSelect,
              filter: '',
              anchorRef,
              paletteRef,
            })
          );
        });

        actFlushSync(() => {
          expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
          expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
          expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
          expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
        });

        actFlushSync(() => {
          root.render(
            createElement(SlashCommandPalette, {
              commands,
              open: false,
              onOpenChange,
              onSelect,
              filter: '',
              anchorRef,
              paletteRef,
            })
          );
        });

        actFlushSync(() => {
          root.render(
            createElement(SlashCommandPalette, {
              commands,
              open: true,
              onOpenChange,
              onSelect,
              filter: '',
              anchorRef,
              paletteRef,
            })
          );
        });

        actFlushSync(() => {
          expect(paletteRef.current?.handleKeyDown(selectionKey)).toBe('handled');
        });

        expect(onSelect).toHaveBeenCalledTimes(1);
        expect(onSelect).toHaveBeenCalledWith(commands[0]);
      });

      cleanup();
    }
  );

  it('resets selected command when filter changes even if result count stays the same', () => {
    const commands: CommandInfo[] = [
      { name: 'alpha', description: 'First' },
      { name: 'beta', description: 'Second' },
      { name: 'gamma', description: 'Third' },
    ];

    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    const anchorEl = document.createElement('div');
    document.body.appendChild(anchorEl);
    const anchorRef = { current: anchorEl };
    const paletteRef = createRef<SlashCommandPaletteHandle>();

    const cleanup = renderInDom((root) => {
      actFlushSync(() => {
        root.render(
          createElement(SlashCommandPalette, {
            commands,
            open: true,
            onOpenChange,
            onSelect,
            filter: '',
            anchorRef,
            paletteRef,
          })
        );
      });

      // Move selection from index 0 -> 2
      actFlushSync(() => {
        expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
        expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
      });

      // Filter changes but still returns all 3 commands.
      actFlushSync(() => {
        root.render(
          createElement(SlashCommandPalette, {
            commands,
            open: true,
            onOpenChange,
            onSelect,
            filter: 'a',
            anchorRef,
            paletteRef,
          })
        );
      });

      actFlushSync(() => {
        expect(paletteRef.current?.handleKeyDown('Enter')).toBe('handled');
      });

      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(commands[0]);
    });

    cleanup();
  });
});

describe('file-mention-palette regression coverage', () => {
  it('resets selected file when filter changes even if result count stays the same', () => {
    const files = ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts'];

    const onSelect = vi.fn();
    const onOpenChange = vi.fn();
    const anchorEl = document.createElement('div');
    document.body.appendChild(anchorEl);
    const anchorRef = { current: anchorEl };
    const paletteRef = createRef<FileMentionPaletteHandle>();

    const cleanup = renderInDom((root) => {
      actFlushSync(() => {
        root.render(
          createElement(FileMentionPalette, {
            files,
            open: true,
            onOpenChange,
            onSelect,
            filter: '',
            anchorRef,
            paletteRef,
          })
        );
      });

      // Move selection from index 0 -> 2.
      actFlushSync(() => {
        expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
        expect(paletteRef.current?.handleKeyDown('ArrowDown')).toBe('handled');
      });

      // Filter changes but list remains the same length.
      actFlushSync(() => {
        root.render(
          createElement(FileMentionPalette, {
            files,
            open: true,
            onOpenChange,
            onSelect,
            filter: 'a',
            anchorRef,
            paletteRef,
          })
        );
      });

      actFlushSync(() => {
        expect(paletteRef.current?.handleKeyDown('Enter')).toBe('handled');
      });

      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect).toHaveBeenCalledWith(files[0]);
    });

    cleanup();
  });

  it('shows a failed file list as an error, not as "No files found"', () => {
    const anchorEl = document.createElement('div');
    document.body.appendChild(anchorEl);

    const cleanup = renderInDom((root) => {
      actFlushSync(() => {
        root.render(
          createElement(FileMentionPalette, {
            files: [],
            open: true,
            error: 'Worktree is missing',
            onOpenChange: vi.fn(),
            onSelect: vi.fn(),
            filter: 'src',
            anchorRef: { current: anchorEl },
          })
        );
      });

      expect(document.body.querySelector('[role="alert"]')?.textContent).toBe(
        "Couldn't load files. Worktree is missing"
      );
      expect(document.body.textContent).not.toContain('No files found');
    });

    cleanup();
  });
});
