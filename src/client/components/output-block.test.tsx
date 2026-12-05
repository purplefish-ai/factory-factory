import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { OutputBlock } from './output-block';

function classesOf(element: React.ReactElement) {
  const match = /^<pre class="([^"]*)"/.exec(renderToStaticMarkup(element));
  if (!match?.[1]) {
    throw new Error('Expected a <pre> with a class attribute');
  }
  return new Set(match[1].split(' '));
}

it('renders extra-small muted output that scrolls sideways and does not cap its height', () => {
  const html = renderToStaticMarkup(<OutputBlock>{'{"a": 1}'}</OutputBlock>);
  expect(html.startsWith('<pre')).toBe(true);
  expect(html).toContain('{&quot;a&quot;: 1}');
  const classes = classesOf(<OutputBlock>x</OutputBlock>);
  for (const name of ['text-xs', 'overflow-x-auto', 'rounded-md', 'bg-muted', 'px-1.5', 'py-1']) {
    expect(classes).toContain(name);
  }
  expect([...classes].some((name) => name.startsWith('max-h-'))).toBe(false);
  expect(classes).not.toContain('whitespace-pre-wrap');
});

it.each([
  ['xs', 'max-h-16'],
  ['sm', 'max-h-32'],
  ['md', 'max-h-40'],
  ['lg', 'max-h-64'],
] as const)('caps the %s height at %s and scrolls vertically', (maxHeight, className) => {
  const classes = classesOf(<OutputBlock maxHeight={maxHeight}>x</OutputBlock>);
  expect(classes).toContain(className);
  expect(classes).toContain('overflow-y-auto');
});

it('wraps long lines on request', () => {
  const classes = classesOf(<OutputBlock wrap>x</OutputBlock>);
  expect(classes).toContain('whitespace-pre-wrap');
  expect(classes).toContain('break-words');
});

it('tints errors and drops the surface for a caller-drawn box', () => {
  const danger = classesOf(<OutputBlock tone="danger">x</OutputBlock>);
  expect(danger).toContain('bg-destructive/10');
  expect(danger).toContain('text-destructive');
  expect(danger).not.toContain('bg-muted');
  const none = classesOf(<OutputBlock tone="none">x</OutputBlock>);
  expect([...none].some((name) => name.startsWith('rounded'))).toBe(false);
  expect([...none].some((name) => name.startsWith('bg-') || name.startsWith('p'))).toBe(false);
});
