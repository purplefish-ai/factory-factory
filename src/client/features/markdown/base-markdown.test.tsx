// @vitest-environment jsdom

import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveWorkspaceFileLink } from '@/client/lib/workspace-file-links';
import { BaseMarkdownRenderer } from './base-markdown';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('BaseMarkdownRenderer workspace file links', () => {
  it('intercepts resolved workspace file links', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onWorkspaceFileLink = vi.fn();

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: '[Concerns](/Users/demo/workspace/.planning/CONCERNS.md:31)',
          resolveWorkspaceFileLink: () => '.planning/CONCERNS.md',
          onWorkspaceFileLink,
        })
      );
    });

    const link = container.querySelector('a');
    expect(link?.getAttribute('target')).toBeNull();

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    const wasNotCanceled = link?.dispatchEvent(event);

    expect(wasNotCanceled).toBe(false);
    expect(onWorkspaceFileLink).toHaveBeenCalledWith('.planning/CONCERNS.md');

    root.unmount();
  });

  it('intercepts middle-clicks on resolved workspace file links', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onWorkspaceFileLink = vi.fn();

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: '[Concerns](/Users/demo/workspace/.planning/CONCERNS.md:31)',
          resolveWorkspaceFileLink: () => '.planning/CONCERNS.md',
          onWorkspaceFileLink,
        })
      );
    });

    const link = container.querySelector('a');
    const event = new MouseEvent('auxclick', {
      bubbles: true,
      button: 1,
      cancelable: true,
    });
    const wasNotCanceled = link?.dispatchEvent(event);

    expect(wasNotCanceled).toBe(false);
    expect(onWorkspaceFileLink).toHaveBeenCalledWith('.planning/CONCERNS.md');

    root.unmount();
  });

  it('ignores non-middle auxclicks on resolved workspace file links', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onWorkspaceFileLink = vi.fn();

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: '[Concerns](/Users/demo/workspace/.planning/CONCERNS.md:31)',
          resolveWorkspaceFileLink: () => '.planning/CONCERNS.md',
          onWorkspaceFileLink,
        })
      );
    });

    const link = container.querySelector('a');
    const event = new MouseEvent('auxclick', {
      bubbles: true,
      button: 2,
      cancelable: true,
    });
    const wasNotCanceled = link?.dispatchEvent(event);

    expect(wasNotCanceled).toBe(true);
    expect(onWorkspaceFileLink).not.toHaveBeenCalled();

    root.unmount();
  });

  it('keeps external links opening in a new tab', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onWorkspaceFileLink = vi.fn();

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: '[GitHub](https://github.com/example/repo)',
          resolveWorkspaceFileLink: () => null,
          onWorkspaceFileLink,
        })
      );
    });

    const link = container.querySelector('a');
    expect(link?.getAttribute('target')).toBe('_blank');
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    const wasNotCanceled = link?.dispatchEvent(event);

    expect(wasNotCanceled).toBe(true);
    expect(onWorkspaceFileLink).not.toHaveBeenCalled();

    root.unmount();
  });

  it.each([
    ['backslashes', String.raw`[foo.ts](C:\repo\src\foo.ts:12)`],
    ['forward slashes', '[foo.ts](C:/repo/src/foo.ts)'],
  ])('opens Windows drive path links written with %s', (_label, content) => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onWorkspaceFileLink = vi.fn();

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content,
          resolveWorkspaceFileLink: (href: string) =>
            resolveWorkspaceFileLink(href, String.raw`C:\repo`),
          onWorkspaceFileLink,
        })
      );
    });

    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toMatch(/^C:/);
    expect(link?.getAttribute('target')).toBeNull();

    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    const wasNotCanceled = link?.dispatchEvent(event);

    expect(wasNotCanceled).toBe(false);
    expect(onWorkspaceFileLink).toHaveBeenCalledWith('src/foo.ts');

    root.unmount();
  });

  it('still blanks javascript: links', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const resolveLink = vi.fn((href: string) =>
      resolveWorkspaceFileLink(href, String.raw`C:\repo`)
    );

    flushSync(() => {
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: '[click me](javascript:alert(1))',
          resolveWorkspaceFileLink: resolveLink,
          onWorkspaceFileLink: vi.fn(),
        })
      );
    });

    const link = container.querySelector('a');
    expect(link?.getAttribute('href')).toBe('');

    root.unmount();
  });
});

describe('BaseMarkdownRenderer typography', () => {
  function renderRoot(props: Parameters<typeof BaseMarkdownRenderer>[0]) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => root.render(createElement(BaseMarkdownRenderer, props)));
    const element = container.firstElementChild;
    root.unmount();
    return element;
  }

  it('owns the prose wrapper, with the relaxed rhythm by default', () => {
    const element = renderRoot({ content: 'Reply', className: 'text-muted-foreground' });
    expect(element?.classList).toContain('prose');
    expect(element?.classList).toContain('leading-loose');
    expect(element?.classList).toContain('text-muted-foreground');
  });

  it('tightens headings, blocks and tables in the compact variant', () => {
    const element = renderRoot({ content: 'Comment', variant: 'compact' });
    expect(element?.classList).toContain('prose');
    expect(element?.classList).not.toContain('leading-loose');
    expect(element?.classList).toContain('[&_:is(p,ul,ol)]:my-1');
    expect(element?.classList).toContain('[&_:is(th,td)]:border');
  });
});

describe('BaseMarkdownRenderer security controls', () => {
  function renderContainer(props: Parameters<typeof BaseMarkdownRenderer>[0]) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() => root.render(createElement(BaseMarkdownRenderer, props)));
    return { container, root };
  }

  const RAW_HTML = [
    '<script>window.injected = true</script>',
    '',
    '<img src="x" onerror="window.injected = true">',
    '',
    '<b onclick="window.injected = true">raw bold</b>',
    '',
    '<a href="javascript:window.injected = true">raw link</a>',
  ].join('\n');

  it.each(['literal', 'sanitized'] as const)(
    'blanks script-capable Markdown URLs with %s HTML',
    (html) => {
      const { container, root } = renderContainer({
        content: [
          '[link](javascript:alert(1))',
          '[upper](JAVASCRIPT:alert(1))',
          '[vb](vbscript:msgbox(1))',
          '[data](data:text/html;base64,PHNjcmlwdD4=)',
          '<javascript:alert(1)>',
          '![image](javascript:alert(1))',
          '[safe](https://example.com)',
        ].join('\n\n'),
        html,
      });
      // Sanitized HTML drops the attribute; the literal path leaves it empty.
      const hrefs = [...container.querySelectorAll('a')].map(
        (link) => link.getAttribute('href') ?? ''
      );
      expect(hrefs).toEqual(['', '', '', '', '', 'https://example.com']);
      expect(container.querySelector('img')?.getAttribute('src') ?? '').toBe('');
      const attributes = [...container.querySelectorAll('*')].flatMap((element) =>
        [...element.attributes].map((attribute) => attribute.value)
      );
      expect(attributes.filter((value) => /javascript:|vbscript:|data:/i.test(value))).toEqual([]);
      root.unmount();
    }
  );

  it('renders raw HTML as literal text by default', () => {
    const { container, root } = renderContainer({ content: RAW_HTML });
    expect(container.querySelector('script, img, b')).toBeNull();
    expect(container.querySelector('[onerror], [onclick]')).toBeNull();
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toContain('<script>window.injected = true</script>');
    expect(container.textContent).toContain('<b onclick="window.injected = true">raw bold</b>');
    root.unmount();
  });

  it('strips scripts, event handlers and script URLs from sanitized HTML', () => {
    const { container, root } = renderContainer({
      content: `<details><summary>Checks</summary></details>\n\n${RAW_HTML}`,
      html: 'sanitized',
    });
    expect(container.querySelector('details summary')?.textContent).toBe('Checks');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onerror], [onclick]')).toBeNull();
    expect(container.querySelector('b')?.textContent).toBe('raw bold');
    expect(container.querySelector('a')?.textContent).toBe('raw link');
    expect(container.querySelector('a')?.getAttribute('href') ?? '').toBe('');
    expect(container.innerHTML).not.toContain('injected');
    root.unmount();
  });
});

describe('BaseMarkdownRenderer component overrides', () => {
  it('keeps Streamdown-only props such as node off the rendered DOM', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    flushSync(() =>
      root.render(
        createElement(BaseMarkdownRenderer, {
          content: [
            'Paragraph with `inline code` and a [link](https://example.com).',
            '```ts\nconst answer = 42;\n```',
            '```\nplain block\n```',
            '![diagram](https://example.com/diagram.png)',
          ].join('\n\n'),
          renderImage: ({ src, alt }) => createElement('img', { src, alt }),
        })
      )
    );

    // Every overridden element is present: inline code, two blocks, links, paragraphs and the image.
    expect(container.querySelector('p code:not(pre code)')?.textContent).toBe('inline code');
    expect(container.querySelector('pre > code.language-ts')?.textContent).toContain(
      'const answer = 42;'
    );
    expect(container.querySelectorAll('pre')).toHaveLength(2);
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/diagram.png'
    );
    expect(container.querySelector('[node]')).toBeNull();
    expect(container.innerHTML).not.toContain('[object Object]');
    root.unmount();
  });
});
