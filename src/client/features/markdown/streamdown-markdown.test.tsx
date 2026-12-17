// @vitest-environment jsdom

import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveWorkspaceFileLink } from '@/client/lib/workspace-file-links';
import { createTestRoot, type TestRoot } from '@/test-utils/react-root';
import { BaseMarkdownRenderer } from './base-markdown';

let root: TestRoot;
let container: HTMLDivElement;
let reducedMotion: boolean;
let notifyMotionChange: (() => void) | undefined;

beforeEach(() => {
  reducedMotion = false;
  notifyMotionChange = undefined;
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return reducedMotion;
    },
    addEventListener: (_event: string, listener: () => void) => {
      notifyMotionChange = listener;
    },
    removeEventListener: () => {
      notifyMotionChange = undefined;
    },
  }));
  root = createTestRoot();
  container = root.container;
});

afterEach(() => root.cleanup());

const render = (props: ComponentProps<typeof BaseMarkdownRenderer>) =>
  act(() => root.render(<BaseMarkdownRenderer {...props} />));

describe('Streamdown Markdown adapter', () => {
  it('retains semantic strong text instead of replacing it with a styled span', async () => {
    await render({ content: '## Heading\n\n**Important** text', streaming: true });
    expect(container.querySelector('h2')?.textContent).toBe('Heading');
    expect(container.querySelector('strong')?.textContent).toBe('Important');
  });

  it('formats incomplete prose and settles to exact Markdown without animated spans', async () => {
    await render({ content: '**Growing bold', streaming: true });
    expect(container.textContent).toBe('Growing bold');
    expect(container.querySelector('[data-sd-animate]')).not.toBeNull();
    await render({ content: '**Growing bold', streaming: false });
    expect(container.textContent).toBe('**Growing bold');
    expect(container.querySelector('[data-sd-animate]')).toBeNull();
  });

  it('does not queue word animations when a large burst arrives', async () => {
    await render({ content: 'word '.repeat(1000), streaming: true });
    const words = [...container.querySelectorAll<HTMLElement>('[data-sd-animate]')];
    expect(words).toHaveLength(1000);
    expect(
      words.every((word) => !Number.parseFloat(word.style.getPropertyValue('--sd-delay')))
    ).toBe(true);
  });

  it('respects reduced motion and responds to preference changes', async () => {
    reducedMotion = true;
    await render({ content: 'Growing prose', streaming: true });
    expect(container.textContent).toBe('Growing prose');
    expect(container.querySelector('[data-sd-animate]')).toBeNull();
    await act(() => {
      reducedMotion = false;
      notifyMotionChange?.();
    });
    expect(container.querySelector('[data-sd-animate]')).not.toBeNull();
    await act(() => {
      reducedMotion = true;
      notifyMotionChange?.();
    });
    expect(container.querySelector('[data-sd-animate]')).toBeNull();
  });

  it('uses the latest workspace link handler even when the text is unchanged', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const resolveWorkspaceFileLink = () => 'src/file.ts';
    const content = '[File](C:/repo/src/file.ts:12)';
    await render({ content, resolveWorkspaceFileLink, onWorkspaceFileLink: first });
    await render({ content, resolveWorkspaceFileLink, onWorkspaceFileLink: second });
    await act(() => container.querySelector('a')?.click());
    expect(second).toHaveBeenCalledWith('src/file.ts');
    expect(first).not.toHaveBeenCalled();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('C:/repo/src/file.ts:12');
  });

  it('updates the file-tab callback without remounting the streaming reply', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const resolveWorkspaceFileLink = () => 'src/file.ts';
    const content = '**Live reply** with a [file](C:/repo/src/file.ts).';
    await render({
      content,
      streaming: true,
      resolveWorkspaceFileLink,
      onWorkspaceFileLink: first,
    });
    const paragraph = container.querySelector('p');
    const word = container.querySelector('[data-sd-animate]');
    expect(paragraph).not.toBeNull();
    expect(word).not.toBeNull();

    await render({
      content,
      streaming: true,
      resolveWorkspaceFileLink,
      onWorkspaceFileLink: second,
    });
    expect(container.querySelector('p')).toBe(paragraph);
    expect(container.querySelector('[data-sd-animate]')).toBe(word);
    await act(() => container.querySelector('a')?.click());
    expect(second).toHaveBeenCalledWith('src/file.ts');
    expect(first).not.toHaveBeenCalled();
  });

  it('opens a relative transcript link in a workspace tab and prevents browser navigation', async () => {
    const openFile = vi.fn();
    await render({
      content: '[Waiting prototype](.context/waiting.html)',
      resolveWorkspaceFileLink: (link) => resolveWorkspaceFileLink(link, '/repo'),
      onWorkspaceFileLink: openFile,
    });

    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    await act(() => {
      container.querySelector('a')?.dispatchEvent(click);
    });
    expect(click.defaultPrevented).toBe(true);
    expect(openFile).toHaveBeenCalledExactlyOnceWith('.context/waiting.html');
  });

  it.each(['/tmp/build%20log.txt:12', 'file:///tmp/build%20log.txt:12'])(
    'opens the host file tab when clicked: %s',
    async (href) => {
      const openFile = vi.fn();
      await render({
        content: `[Build log](${href})`,
        resolveWorkspaceFileLink: (link) => resolveWorkspaceFileLink(link, '/repo'),
        onWorkspaceFileLink: openFile,
      });

      expect(openFile).not.toHaveBeenCalled();
      await act(() => container.querySelector('a')?.click());
      expect(openFile).toHaveBeenCalledExactlyOnceWith('/tmp/build log.txt');
    }
  );

  it('preserves local image sources, literal HTML and the existing unsafe-link policy', async () => {
    const sources: (string | undefined)[] = [];
    await render({
      content: '![Preview](./image.png)\n\n<em>literal</em>\n\n[Unsafe](javascript:alert%281%29)',
      renderImage: ({ src }) => {
        sources.push(src);
        return <span>Preview</span>;
      },
    });
    expect(sources).toContain('./image.png');
    expect(container.textContent).toContain('<em>literal</em>');
    expect(container.querySelector('em')).toBeNull();
    expect(container.querySelector('a')?.getAttribute('href')).toBe('');
  });

  it('retains reference links and fenced code while streaming', async () => {
    await render({
      content: 'See [docs][ref].\n\n```ts\nconst x = 1;\n```\n\n[ref]: https://example.com',
      streaming: true,
    });
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.querySelector('pre code')?.textContent).toBe('const x = 1;\n');
    expect(container.querySelector('pre [data-sd-animate]')).toBeNull();
  });

  it('re-renders only the growing tail block while streaming', async () => {
    const resolveWorkspaceFileLink = vi.fn(() => null);
    await render({
      content: '[stable](https://example.com)\n\nGrowing',
      streaming: true,
      resolveWorkspaceFileLink,
    });
    expect(resolveWorkspaceFileLink).toHaveBeenCalledTimes(1);
    await render({
      content: '[stable](https://example.com)\n\nGrowing tail',
      streaming: true,
      resolveWorkspaceFileLink,
    });
    await render({
      content: '[stable](https://example.com)\n\nGrowing tail text',
      streaming: true,
      resolveWorkspaceFileLink,
    });
    expect(resolveWorkspaceFileLink).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('Growing tail text');
  });
});

describe('assistant file citations', () => {
  const resolve = (href: string) => resolveWorkspaceFileLink(href, '/repo');
  const openFile = vi.fn();
  const options = {
    assistantFileCitations: true,
    resolveWorkspaceFileLink: resolve,
    onWorkspaceFileLink: openFile,
  };
  const path = '/repo/.tmp/performance pilot/Performance-Review.xlsx';
  const token = `:codex-file-citation{path="${path}" artifact_kind="workbook" purpose="output" sheet="Budget" range="A1:D8"}`;

  it('opens the exact workbook and keeps its location outside the link', async () => {
    await render({ ...options, content: `| Output |\n| --- |\n| **${token}** |` });
    const link = container.querySelector('td strong a');
    if (!link) {
      throw new Error('Missing workbook link');
    }
    expect(link?.textContent).toBe('Performance-Review.xlsx');
    expect(link.getAttribute('title')).toBe(path);
    expect(container.textContent).toContain('Budget!A1:D8');
    for (const [event, button] of [
      ['click', 0],
      ['auxclick', 1],
    ] as const) {
      openFile.mockClear();
      link.dispatchEvent(new MouseEvent(event, { button, bubbles: true, cancelable: true }));
      expect(openFile).toHaveBeenCalledExactlyOnceWith(
        '.tmp/performance pilot/Performance-Review.xlsx'
      );
    }
  });

  it.each([
    ['src/file.ts', '/repo', 'src/file.ts'],
    ['C:\\repo\\a.txt', 'C:/repo', 'a.txt'],
    ['/tmp/data.csv', '/repo', '/tmp/data.csv'],
    ['file:///repo/a%20b.txt', '/repo', 'a b.txt'],
    ['/repo/a%20#?.txt', '/repo', 'a%20#?.txt'],
  ])('opens %s without changing its filename', async (target, root, expected) => {
    openFile.mockClear();
    await render({
      ...options,
      content: `:codex-file-citation{path="${target}"}`,
      resolveWorkspaceFileLink: (href) => resolveWorkspaceFileLink(href, root),
    });
    container.querySelector('a')?.click();
    expect(openFile).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it.each([
    '/other/a.txt',
    '/repo/../repo/a.txt',
    'file://host/repo/file.txt',
    '//host/repo/a.txt',
    'javascript:bad',
    'https://example.com/a.pdf',
  ])('keeps rejected %s readable without navigation', async (target) => {
    await render({ ...options, content: `:codex-file-citation{path="${target}"}` });
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toBe(target);
  });

  it('preserves Markdown escapes and entities next to valid and rejected paths', async () => {
    const web = ':codex-file-citation{path="https://example.com/a.pdf" purpose="x &amp; y"}';
    await render({ ...options, content: `A &amp; B ${web} and ${token} \\* done` });
    expect([...container.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      'Performance-Review.xlsx',
    ]);
    expect(container.textContent).toBe(
      'A & B https://example.com/a.pdf and Performance-Review.xlsx (Budget!A1:D8) * done'
    );
  });

  it('does not expose automatic links in citations split by formatting', async () => {
    await render({
      ...options,
      content: ':codex-file-citation{path="https://example.com/a.pdf" purpose="**sample**"}',
    });
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain('https://example.com/a.pdf');
  });

  it('rechecks destinations and uses the latest callback', async () => {
    const next = vi.fn();
    await render({ ...options, content: token });
    const link = container.querySelector('a');
    await render({ ...options, content: token, onWorkspaceFileLink: next });
    expect(container.querySelector('a')).toBe(link);
    link?.click();
    expect(next).toHaveBeenCalledOnce();
    await render({ ...options, content: token, resolveWorkspaceFileLink: () => null });
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain(path);
    await render({ ...options, content: token, onWorkspaceFileLink: undefined });
    expect(container.querySelector('a')).toBeNull();
    expect(container.textContent).toContain(path);
  });

  it('leaves generic Markdown, code, escapes, HTML and existing links alone', async () => {
    await render({ content: token });
    expect(container.textContent).toBe(token);
    const content = [
      `\`${token}\``,
      `~~~\n${token}\n~~~`,
      `\\${token}`,
      `&#58;${token.slice(1)}`,
      `<span title='${token}'>Example</span>`,
      `[${token}](/repo/a.txt)`,
      `![${token}](image.png)`,
      '[/repo/a.txt](/repo/a.txt)',
    ].join('\n\n');
    await render({ ...options, content });
    expect([...container.querySelectorAll('a')].map((a) => a.textContent)).toEqual([
      token,
      '/repo/a.txt',
    ]);
    expect(container.textContent?.split(token)).toHaveLength(7);
    expect(container.querySelector('img')?.alt).toBe(token);
  });
});
