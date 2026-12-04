// @vitest-environment jsdom

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import type { CodexFileChangeEntry } from './file-change-parser';
import { CodexFileChangeRenderer } from './file-change-renderer';

it('keeps an expanded diff attached to its file when another change is inserted', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const change: CodexFileChangeEntry = { path: 'src/a.ts', kind: 'update', diff: '+original' };
  const render = (changes: CodexFileChangeEntry[]) => {
    flushSync(() => root.render(<CodexFileChangeRenderer payload={{ changes }} />));
  };

  try {
    render([change]);
    const preview = container.querySelector('[data-slot="collapsible"]');
    const toggle = preview?.querySelector<HTMLButtonElement>('button[aria-expanded]');
    if (!(preview && toggle)) {
      throw new Error('Expected a diff preview');
    }
    flushSync(() => toggle.click());

    render([
      { path: 'src/b.ts', kind: 'create', diff: '+new' },
      { ...change, diff: '+updated' },
    ]);

    const previews = container.querySelectorAll('[data-slot="collapsible"]');
    expect(previews[0]?.getAttribute('data-state')).toBe('closed');
    expect(previews[1]).toBe(preview);
    expect(previews[1]?.getAttribute('data-state')).toBe('open');
    expect(previews[1]?.textContent).toContain('+updated');
  } finally {
    root.unmount();
  }
});
