// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import {
  A2UI_BASIC_CATALOG_ID,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { WidgetSurfaceRenderer } from './widget-surface-renderer';

const message: WidgetSurface = {
  version: '1.0',
  createSurface: {
    surfaceId: 'test-run',
    catalogId: A2UI_BASIC_CATALOG_ID,
    components: [
      { id: 'root', component: 'Card', child: 'content' },
      { id: 'content', component: 'Column', children: ['summary'] },
      { id: 'summary', component: 'Text', text: { '@path': '/summary' } },
    ],
    dataModel: { summary: '![logo](https://example.com/image.png) <img src=x> 42 passed' },
  },
};

describe('inline widget renderer', () => {
  it('renders bound strings as literal text without HTML, links or network assets', async () => {
    await checkRender(
      <WidgetSurfaceRenderer
        widget={{ publicationId: 'first', surface: message, fallback: 'Fallback' }}
      />,
      (container) => {
        expect(container.textContent).toContain(message.createSurface.dataModel?.summary);
        expect(container.querySelector('a, img')).toBeNull();
        expect(container.querySelector('[data-testid="agent-widget-surface"]')).not.toBeNull();
      }
    );
  });

  it('uses literal fallback and reports a stable diagnostic when the SDK rejects a surface', async () => {
    const invalid: WidgetSurface = {
      ...message,
      createSurface: { ...message.createSurface, components: [] },
    };
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await checkRender(
        <WidgetSurfaceRenderer
          widget={{ publicationId: 'second', surface: invalid, fallback: '<img src=x>' }}
        />,
        (container) => {
          expect(container.textContent).toBe('<img src=x>');
          expect(container.querySelector('img')).toBeNull();
        }
      );
      expect(diagnostic.mock.calls).toEqual([
        ['[chat] Could not prepare an agent widget', { code: 'a2ui-widget-processing-failed' }],
      ]);
    } finally {
      diagnostic.mockRestore();
    }
  });
});

async function checkRender(element: ReactNode, check: (container: HTMLElement) => void) {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(() => root.render(element));
    check(container);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
}
