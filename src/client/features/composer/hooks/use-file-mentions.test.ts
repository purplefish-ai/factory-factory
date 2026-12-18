// @vitest-environment jsdom

import { createElement, createRef, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type FileMentionFileQuery, useFileMentions } from './use-file-mentions';

interface ProjectScope {
  projectId: string;
}

const filesQuery: { error: Error | null } = { error: null };
const useFilesQuery = vi.fn<FileMentionFileQuery<ProjectScope>['useQuery']>((_input, options) => ({
  data: filesQuery.error || !options.enabled ? undefined : { files: [] },
  isLoading: false,
  error: filesQuery.error,
}));
const fileQuery: FileMentionFileQuery<ProjectScope> = { useQuery: useFilesQuery };

type FileMentionsResult = ReturnType<typeof useFileMentions>;

interface HarnessProps {
  scopeReady: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
  onResult: (result: FileMentionsResult) => void;
}

function Harness({ scopeReady, inputRef, onChange, onResult }: HarnessProps) {
  const result = useFileMentions({
    fileQuery,
    scope: { projectId: 'project-1' },
    scopeReady,
    inputRef,
    onChange,
  });
  onResult(result);
  return createElement('textarea', { ref: inputRef });
}

interface RenderedHook {
  getResult: () => FileMentionsResult;
  onChange: ReturnType<typeof vi.fn<(value: string) => void>>;
  textarea: HTMLTextAreaElement;
}

const mountedRoots: Array<{ container: HTMLDivElement; root: Root }> = [];

function renderHook({ scopeReady = true } = {}): RenderedHook {
  const container = document.createElement('div');
  const root = createRoot(container);
  const inputRef = createRef<HTMLTextAreaElement>();
  const onChange = vi.fn<(value: string) => void>();
  let result: FileMentionsResult | undefined;

  document.body.appendChild(container);
  mountedRoots.push({ container, root });
  flushSync(() => {
    root.render(
      createElement(Harness, {
        scopeReady,
        inputRef,
        onChange,
        onResult: (nextResult) => {
          result = nextResult;
        },
      })
    );
  });

  const textarea = inputRef.current;
  if (!textarea) {
    throw new Error('Expected the hook harness to render a textarea');
  }

  return {
    getResult: () => {
      if (!result) {
        throw new Error('Expected the hook harness to expose a result');
      }
      return result;
    },
    onChange,
    textarea,
  };
}

function openMentionMenu(rendered: RenderedHook, value: string) {
  rendered.textarea.value = value;
  rendered.textarea.setSelectionRange(value.length, value.length);
  flushSync(() => {
    rendered.getResult().detectFileMention(value);
  });
  expect(rendered.getResult().fileMentionMenuOpen).toBe(true);
}

afterEach(() => {
  vi.useRealTimers();
  filesQuery.error = null;
  useFilesQuery.mockClear();
  for (const { container, root } of mountedRoots.splice(0)) {
    flushSync(() => root.unmount());
    container.remove();
  }
});

describe('useFileMentions file list', () => {
  it('fetches only while the menu is open, with the scope and the typed filter', () => {
    vi.useFakeTimers();
    const rendered = renderHook();
    expect(useFilesQuery).toHaveBeenLastCalledWith(
      { projectId: 'project-1', query: undefined, limit: 50 },
      { enabled: false, staleTime: 30_000, trpc: { abortOnUnmount: true } }
    );

    openMentionMenu(rendered, 'see @src/ma');
    expect(rendered.getResult().filesLoading).toBe(true);
    flushSync(() => vi.advanceTimersByTime(100));
    expect(useFilesQuery).toHaveBeenLastCalledWith(
      { projectId: 'project-1', query: 'src/ma', limit: 50 },
      { enabled: true, staleTime: 30_000, trpc: { abortOnUnmount: true } }
    );
  });

  it('starts only the empty and settled lookups and consumes Enter while pending', () => {
    vi.useFakeTimers();
    const rendered = renderHook();
    for (const prefix of [
      '@',
      '@s',
      '@sr',
      '@src',
      '@src/',
      '@src/m',
      '@src/ma',
      '@src/mai',
      '@src/main',
    ]) {
      openMentionMenu(rendered, prefix);
      flushSync(() => vi.advanceTimersByTime(30));
    }
    const { delegateToFileMentionMenu } = rendered.getResult();
    expect(delegateToFileMentionMenu(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(
      'handled'
    );
    for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) {
      const event = new KeyboardEvent('keydown', { key: 'Enter', [modifier]: true });
      expect(delegateToFileMentionMenu(event)).toBe('passthrough');
    }
    flushSync(() => vi.advanceTimersByTime(100));
    expect(
      useFilesQuery.mock.calls
        .filter(([, options]) => options.enabled)
        .map(([input]) => input.query)
    ).toEqual(['', 'src/main']);
    openMentionMenu(rendered, '@old');
    flushSync(() => rendered.getResult().handleFileMentionMenuClose());
    flushSync(() => vi.advanceTimersByTime(200));
    expect(
      useFilesQuery.mock.calls.some(([input, opts]) => input.query === 'old' && opts.enabled)
    ).toBe(false);
  });

  it('does not fetch before the scope is ready', () => {
    const rendered = renderHook({ scopeReady: false });
    openMentionMenu(rendered, '@src');
    expect(useFilesQuery).toHaveBeenLastCalledWith(
      { projectId: 'project-1', query: undefined, limit: 50 },
      { enabled: false, staleTime: 30_000, trpc: { abortOnUnmount: true } }
    );
  });

  it('passes a failed file list to the palette instead of an empty one', () => {
    filesQuery.error = new Error('Repository is unavailable');
    const rendered = renderHook();
    openMentionMenu(rendered, '@src');
    expect(rendered.getResult().files).toEqual([]);
    expect(rendered.getResult().filesError).toBe('Repository is unavailable');
  });
});

describe('useFileMentions selection', () => {
  it('does not insert a file after the cursor moves before the active mention', () => {
    const rendered = renderHook();
    const value = 'Hello @src';
    openMentionMenu(rendered, value);

    rendered.textarea.setSelectionRange(3, 3);
    flushSync(() => {
      rendered.getResult().handleFileMentionSelect('src/foo.ts');
    });

    expect(rendered.textarea.value).toBe(value);
    expect(rendered.onChange).not.toHaveBeenCalled();
    expect(rendered.getResult().fileMentionMenuOpen).toBe(false);
    expect(rendered.getResult().fileMentionFilter).toBe('');
  });

  it('does not insert a file after the cursor moves inside the active mention', () => {
    const rendered = renderHook();
    const value = '@src';
    openMentionMenu(rendered, value);

    rendered.textarea.setSelectionRange(1, 1);
    flushSync(() => {
      rendered.getResult().handleFileMentionSelect('src/bar.ts');
    });

    expect(rendered.textarea.value).toBe(value);
    expect(rendered.onChange).not.toHaveBeenCalled();
    expect(rendered.getResult().fileMentionMenuOpen).toBe(false);
    expect(rendered.getResult().fileMentionFilter).toBe('');
  });

  it('does not insert a file when the live selection is not collapsed', () => {
    const rendered = renderHook();
    const value = '@src trailing text';
    openMentionMenu(rendered, '@src');

    rendered.textarea.value = value;
    rendered.textarea.setSelectionRange(4, 13);
    flushSync(() => {
      rendered.getResult().handleFileMentionSelect('src/foo.ts');
    });

    expect(rendered.textarea.value).toBe(value);
    expect(rendered.onChange).not.toHaveBeenCalled();
    expect(rendered.getResult().fileMentionMenuOpen).toBe(false);
    expect(rendered.getResult().fileMentionFilter).toBe('');
  });

  it('inserts a file when the cursor remains at the end of the active mention', () => {
    const rendered = renderHook();
    openMentionMenu(rendered, 'Hello @src');

    flushSync(() => {
      rendered.getResult().handleFileMentionSelect('src/foo.ts');
    });

    const expectedValue = 'Hello @src/foo.ts ';
    expect(rendered.textarea.value).toBe(expectedValue);
    expect(rendered.textarea.selectionStart).toBe(expectedValue.length);
    expect(rendered.textarea.selectionEnd).toBe(expectedValue.length);
    expect(rendered.onChange).toHaveBeenCalledOnce();
    expect(rendered.onChange).toHaveBeenCalledWith(expectedValue);
  });

  it.each([
    {
      separator: 'space',
      value: '@one and @two',
      expectedValue: '@src/foo.ts and @two',
    },
    {
      separator: 'newline',
      value: '@one\nand @two',
      expectedValue: '@src/foo.ts\nand @two',
    },
    {
      separator: 'tab',
      value: '@one\tand @two',
      expectedValue: '@src/foo.ts\tand @two',
    },
  ])(
    'reuses the $separator at the live cursor after inserting a file mention',
    ({ value, expectedValue }) => {
      const rendered = renderHook();
      openMentionMenu(rendered, value);

      rendered.textarea.setSelectionRange(4, 4);
      flushSync(() => {
        rendered.getResult().handleFileMentionSelect('src/foo.ts');
      });

      expect(rendered.textarea.value).toBe(expectedValue);
      expect(rendered.textarea.selectionStart).toBe(11);
      expect(rendered.textarea.selectionEnd).toBe(11);
      expect(rendered.onChange).toHaveBeenCalledWith(expectedValue);
    }
  );
});
