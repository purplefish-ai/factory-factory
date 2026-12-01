// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { within } from 'storybook/test';
import { describe, expect, it, vi } from 'vitest';
import {
  A2UI_BASIC_CATALOG_ID,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { WidgetSurfaceRenderer } from './widget-surface-renderer';
import { testRunReviewWidget } from './widget-surface-renderer.story-fixtures';

const boundSummary = '![logo](https://example.com/image.png) <img src=x> 42 passed';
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
    dataModel: { summary: boundSummary },
  },
};

describe('inline widget renderer', () => {
  it('renders bound strings as literal text without HTML, links or network assets', async () => {
    await checkRender(
      <WidgetSurfaceRenderer
        widget={{ publicationId: 'first', surface: message, fallback: 'Fallback' }}
      />,
      (container) => {
        expect(container.textContent).toContain(boundSummary);
        expect(container.querySelector('a, img')).toBeNull();
        expect(within(container).getByRole('region', { name: 'Agent widget' })).toBeTruthy();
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

  it('shows failures first and lets users inspect the full report without a composer', async () => {
    await checkRender(<WidgetSurfaceRenderer widget={testRunReviewWidget} />, async (container) => {
      const card = within(within(container).getByRole('region', { name: 'Chat test results' }));
      expect(card.getByRole('heading', { name: 'Chat test results' })).toBeTruthy();
      expect(card.queryByText('Widget catalog')).toBeNull();
      expect(card.queryByRole('button', { name: 'Draft investigation' })).toBeNull();
      expect(card.queryByRole('checkbox')).toBeNull();

      const replay = card.getByRole('button', { name: 'Transcript replay' });
      expect(replay.getAttribute('aria-expanded')).toBe('false');
      await act(() => replay.click());
      expect(replay.getAttribute('aria-expanded')).toBe('true');
      expect(card.getByText(/Found two rows with the same ID/)).toBeTruthy();
      await act(() => replay.click());
      expect(card.queryByText(/Found two rows with the same ID/)).toBeNull();

      await act(() => card.getByRole('button', { name: 'All suites (3)' }).click());
      expect(card.getByText('Widget catalog')).toBeTruthy();
    });
  });

  it('drafts follow-ups from only the selected suites and announces the draft', async () => {
    const drafts: string[] = [];
    await checkRender(
      <WidgetSurfaceRenderer
        widget={testRunReviewWidget}
        onDraftFollowup={(draft) => drafts.push(draft)}
      />,
      async (container) => {
        const card = within(container);
        const investigate = card.getByRole('button', { name: 'Draft investigation' });
        const rerun = card.getByRole('button', { name: 'Draft rerun' });
        expect(drafts).toEqual([]);

        await act(() => card.getByRole('checkbox', { name: 'Select Queue recovery' }).click());
        await act(() => investigate.click());
        expect(drafts).toEqual([
          'Investigate the failures in Transcript replay and Queue recovery. Explain the first concrete cause you find and suggest the smallest fix.',
        ]);
        expect(card.getByRole('status').textContent).toBe('Draft added to composer.');

        await act(() => card.getByRole('checkbox', { name: 'Select Transcript replay' }).click());
        await act(() => rerun.click());
        expect(drafts.at(-1)).toBe(
          'Rerun Queue recovery. Report which tests still fail and whether their output changed.'
        );
        await act(() => card.getByRole('checkbox', { name: 'Select Queue recovery' }).click());
        expect(rerun.hasAttribute('disabled')).toBe(true);
        expect(investigate.hasAttribute('disabled')).toBe(true);

        await act(() => card.getByRole('button', { name: 'All suites (3)' }).click());
        await act(() => card.getByRole('checkbox', { name: 'Select Widget catalog' }).click());
        expect(investigate.hasAttribute('disabled')).toBe(true);
        await act(() => rerun.click());
        expect(drafts.at(-1)).toBe(
          'Rerun Widget catalog. Report which tests still fail and whether their output changed.'
        );
      }
    );
  });

  it('distinguishes suites sharing a name in their controls and the resulting draft', async () => {
    const [report] = testRunReviewWidget.surface.createSurface.components;
    if (!report) {
      throw new Error('Missing test run fixture');
    }
    const widget = {
      ...testRunReviewWidget,
      surface: {
        ...testRunReviewWidget.surface,
        createSurface: {
          ...testRunReviewWidget.surface.createSurface,
          components: [
            {
              ...report,
              suites: report.suites.map((suite) =>
                suite.id === 'catalog' ? { ...suite, name: 'Transcript replay' } : suite
              ),
            },
          ],
        },
      },
    };
    const drafts: string[] = [];
    await checkRender(
      <WidgetSurfaceRenderer widget={widget} onDraftFollowup={(draft) => drafts.push(draft)} />,
      async (container) => {
        const card = within(container);
        const firstSelection = card.getByRole('checkbox', {
          name: 'Select Transcript replay (replay)',
        });
        expect(firstSelection.getAttribute('aria-checked')).toBe('true');
        expect(card.getByRole('checkbox', { name: 'Select Queue recovery' })).toBeTruthy();
        await act(() => card.getByRole('button', { name: 'All suites (3)' }).click());
        await act(() => firstSelection.click());
        await act(() =>
          card.getByRole('checkbox', { name: 'Select Transcript replay (catalog)' }).click()
        );
        await act(() => card.getByRole('button', { name: 'Draft rerun' }).click());
        expect(drafts).toEqual([
          'Rerun Transcript replay (catalog). Report which tests still fail and whether their output changed.',
        ]);
      }
    );
  });
});

async function checkRender(
  element: ReactNode,
  check: (container: HTMLElement) => void | Promise<void>
) {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    await act(() => root.render(element));
    await check(container);
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  }
}
