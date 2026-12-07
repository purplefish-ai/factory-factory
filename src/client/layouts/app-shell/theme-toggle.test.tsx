// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { ThemeToggle } from './theme-toggle';

it('renders the working toggle on its first render, before any effect runs', () => {
  // Static rendering runs no effects, so this is the markup React first commits.
  const body = new DOMParser().parseFromString(
    renderToStaticMarkup(<ThemeToggle />),
    'text/html'
  ).body;
  const trigger = body.querySelector('button');

  expect(trigger?.textContent).toBe('Toggle theme');
  expect(trigger?.disabled).toBe(false);
  expect(trigger?.getAttribute('aria-haspopup')).toBe('menu');
  // Both icons render; the `.dark` class index.html sets on <html> picks the visible one.
  expect(trigger?.querySelector('svg.dark\\:scale-0')).not.toBeNull();
  expect(trigger?.querySelector('svg.dark\\:scale-100')).not.toBeNull();
});
