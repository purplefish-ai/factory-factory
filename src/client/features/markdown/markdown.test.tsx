// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from './markdown';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('uses Streamdown for live application Markdown and settles to exact static content', async () => {
  await act(() => root.render(<MarkdownRenderer content="**Growing bold" streaming />));
  expect(container.textContent).toBe('Growing bold');
  expect(container.querySelector('strong')?.textContent).toBe('Growing bold');
  expect(container.querySelector('[data-sd-animate]')).not.toBeNull();

  await act(() => root.render(<MarkdownRenderer content="**Growing bold" />));
  expect(container.textContent).toBe('**Growing bold');
  expect(container.querySelector('[data-sd-animate]')).toBeNull();
});

it('shows historical messages immediately without reveal spans', async () => {
  await act(() =>
    root.render(<MarkdownRenderer content={'## Saved reply\n\n**Finished** text.'} />)
  );
  expect(container.querySelector('h2')?.textContent).toBe('Saved reply');
  expect(container.querySelector('strong')?.textContent).toBe('Finished');
  expect(container.querySelector('[data-sd-animate]')).toBeNull();
});

const GITHUB_COMMENT = [
  '<details>',
  '<summary>Walkthrough</summary>',
  '',
  'The **change** in detail.',
  '',
  '</details>',
  '',
  '<script>window.injected = true</script>',
  '',
  '<img src="https://example.com/diagram.png" alt="Diagram" onerror="window.injected = true">',
].join('\n');

it('shows HTML in Markdown as literal text by default', async () => {
  await act(() => root.render(<MarkdownRenderer content={GITHUB_COMMENT} />));
  expect(container.querySelector('details')).toBeNull();
  expect(container.textContent).toContain('<summary>Walkthrough</summary>');
});

it('renders sanitized HTML for GitHub content', async () => {
  await act(() => root.render(<MarkdownRenderer content={GITHUB_COMMENT} html="sanitized" />));
  const details = container.querySelector('details');
  expect(details?.querySelector('summary')?.textContent).toBe('Walkthrough');
  expect(details?.querySelector('strong')?.textContent).toBe('change');
  expect(container.querySelector('script')).toBeNull();
  expect(container.textContent).not.toContain('window.injected');
  const image = container.querySelector('img');
  expect(image?.getAttribute('src')).toBe('https://example.com/diagram.png');
  expect(image?.getAttribute('alt')).toBe('Diagram');
  expect(image?.hasAttribute('onerror')).toBe(false);
});
