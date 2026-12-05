import { describe, expect, it } from 'vitest';
import { safeMarkdownUrl } from './markdown-url-policy';

describe('safeMarkdownUrl', () => {
  it.each([
    'https://example.com/a?b=c#d',
    'HTTP://example.com',
    'mailto:dev@example.com',
    'ircs://irc.example.com/channel',
    'xmpp:dev@example.com',
    '/absolute/path',
    'relative/path.md',
    '#heading',
    '?query=a:b',
    'docs/a:b.md',
  ])('keeps %s', (url) => {
    expect(safeMarkdownUrl(url)).toBe(url);
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'C:%5Crepo%5Cfile.ts',
  ])('blanks %s', (url) => {
    expect(safeMarkdownUrl(url)).toBe('');
  });
});
