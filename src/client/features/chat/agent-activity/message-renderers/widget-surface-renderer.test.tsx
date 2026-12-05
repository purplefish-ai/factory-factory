// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { within } from 'storybook/test';
import { describe, expect, it, vi } from 'vitest';
import { ArchivedChatMessageSchema } from '@/shared/acp-protocol/protocol/archived-message-schema';
import {
  A2UI_BASIC_CATALOG_ID,
  WIDGET_MAX_DEPTH,
  type WidgetPublication,
  WidgetPublicationSchema,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { WidgetSurfaceRenderer } from './widget-surface-renderer';
import { testRunReviewWidget } from './widget-surface-renderer.story-fixtures';

type BasicSurface = Extract<
  WidgetSurface['createSurface'],
  { catalogId: typeof A2UI_BASIC_CATALOG_ID }
>;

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

function basicWidget(
  components: BasicSurface['components'],
  dataModel?: BasicSurface['dataModel']
): WidgetPublication {
  return {
    publicationId: 'basic',
    fallback: 'Plain fallback <b>text</b>',
    surface: {
      version: '1.0',
      createSurface: {
        surfaceId: 'basic',
        catalogId: A2UI_BASIC_CATALOG_ID,
        components,
        ...(dataModel ? { dataModel } : {}),
      },
    },
  };
}

// A row as the session archive stores it in `.context/closed-sessions/*.json`.
const archivedWidgetRow = `{
  "id": "widget:chat-test-run-widget",
  "source": "agent",
  "order": 4,
  "timestamp": "2026-12-01T10:00:00.000Z",
  "message": {
    "type": "widget_surface",
    "widget": {
      "publicationId": "chat-test-run-widget",
      "fallback": "Chat test run: 42 passed, 2 failed in 18 seconds.",
      "surface": {
        "version": "1.0",
        "createSurface": {
          "surfaceId": "chat-test-run",
          "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
          "components": [
            { "id": "root", "component": "Card", "child": "content" },
            { "id": "content", "component": "Column", "children": ["title", "summary", "totals"] },
            { "id": "title", "component": "Text", "text": "Chat test run" },
            { "id": "summary", "component": "Text", "text": { "@path": "/summary" } },
            { "id": "totals", "component": "Row", "children": ["passed", "failed"] },
            { "id": "passed", "component": "Text", "variant": "caption", "text": "42 passed" },
            { "id": "failed", "component": "Text", "variant": "caption", "text": "2 failed" }
          ],
          "dataModel": { "summary": "42 passed · 2 failed · 18 seconds" }
        }
      }
    }
  }
}`;

function renderedText(container: HTMLElement) {
  return [...container.querySelectorAll('p')].map((paragraph) => ({
    text: paragraph.textContent,
    caption: paragraph.classList.contains('text-muted-foreground'),
  }));
}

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

  it('renders each basic component in nested layout with literal and bound text', async () => {
    const widget = basicWidget(
      [
        { id: 'root', component: 'Card', child: 'content' },
        { id: 'content', component: 'Column', children: ['title', 'totals', 'inner'] },
        { id: 'title', component: 'Text', text: 'Chat test run' },
        { id: 'totals', component: 'Row', children: ['passed', 'failed'] },
        { id: 'passed', component: 'Text', variant: 'caption', text: { '@path': '/passed' } },
        { id: 'failed', component: 'Text', variant: 'body', text: '2 failed' },
        { id: 'inner', component: 'Card', child: 'note' },
        { id: 'note', component: 'Text', text: { '@path': '/note' } },
      ],
      { passed: '42 passed', note: 'Line one\nLine two' }
    );
    await checkRender(<WidgetSurfaceRenderer widget={widget} />, (container) => {
      const surface = within(container).getByRole('region', { name: 'Agent widget' });
      expect(surface.dataset.testid).toBe('agent-widget-surface');
      expect(renderedText(surface)).toEqual([
        { text: 'Agent widget', caption: true },
        { text: 'Chat test run', caption: false },
        { text: '42 passed', caption: true },
        { text: '2 failed', caption: false },
        { text: 'Line one\nLine two', caption: false },
      ]);

      const card = surface.children[1];
      const column = card?.firstElementChild;
      const row = column?.children[1];
      const innerCard = column?.children[2];
      expect(card?.className).toBe('min-w-0');
      expect(column?.className).toBe('flex min-w-0 flex-col gap-1');
      expect(row?.className).toBe('flex min-w-0 flex-wrap gap-3');
      expect(row?.children).toHaveLength(2);
      expect(innerCard?.className).toBe('min-w-0');
      expect(innerCard?.textContent).toBe('Line one\nLine two');
      expect(surface.querySelector('[class*="caption"]')).toBeNull();
    });
  });

  it('renders HTML-looking literals and bindings as text', async () => {
    const markup = '<script>alert(1)</script><a href="javascript:alert(1)">x</a>';
    const widget = basicWidget(
      [
        { id: 'root', component: 'Row', children: ['literal', 'bound'] },
        { id: 'literal', component: 'Text', text: markup },
        { id: 'bound', component: 'Text', text: { '@path': '/markup' } },
      ],
      { markup: '<img src=x onerror=alert(1)><style>*{display:none}</style>' }
    );
    await checkRender(<WidgetSurfaceRenderer widget={widget} />, (container) => {
      expect(container.querySelector('script, a, img, style')).toBeNull();
      expect(renderedText(container).map(({ text }) => text)).toEqual([
        'Agent widget',
        markup,
        '<img src=x onerror=alert(1)><style>*{display:none}</style>',
      ]);
    });
  });

  it.each<[string, WidgetPublication]>([
    ['no components', basicWidget([])],
    [
      'a missing binding',
      basicWidget([{ id: 'root', component: 'Text', text: { '@path': '/x' } }]),
    ],
    [
      'a binding to an inherited property',
      basicWidget([{ id: 'root', component: 'Text', text: { '@path': '/constructor' } }], {
        summary: 'unused',
      }),
    ],
    [
      'a binding to an own __proto__ key',
      (() => {
        const dataModel: Record<string, string> = {};
        Object.defineProperty(dataModel, '__proto__', { value: 'polluted', enumerable: true });
        return basicWidget(
          [{ id: 'root', component: 'Text', text: { '@path': '/__proto__' } }],
          dataModel
        );
      })(),
    ],
    [
      'a tree deeper than the limit',
      basicWidget(
        Array.from({ length: WIDGET_MAX_DEPTH + 1 }, (_, index) =>
          index === WIDGET_MAX_DEPTH
            ? { id: `n${index}`, component: 'Text' as const, text: 'Deep leaf' }
            : {
                id: index === 0 ? 'root' : `n${index}`,
                component: 'Card' as const,
                child: `n${index + 1}`,
              }
        )
      ),
    ],
  ])('shows the literal fallback and a stable diagnostic for %s', async (_name, widget) => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await checkRender(<WidgetSurfaceRenderer widget={widget} />, (container) => {
        expect(container.textContent).toBe(widget.fallback);
        expect(container.querySelector('b, [data-testid="agent-widget-surface"]')).toBeNull();
        expect(container.textContent).not.toContain('polluted');
        expect(container.textContent).not.toContain('function');
      });
      expect(diagnostic.mock.calls).toEqual([
        ['[chat] Could not prepare an agent widget', { code: 'a2ui-widget-processing-failed' }],
      ]);
    } finally {
      diagnostic.mockRestore();
    }
  });

  it('relies on the shared schema to reject oversized and unknown widgets before rendering', () => {
    const leaves = Array.from({ length: 64 }, (_, index) => ({
      id: `t${index}`,
      component: 'Text' as const,
      text: 'x',
    }));
    const tooMany = basicWidget([
      { id: 'root', component: 'Column', children: leaves.map(({ id }) => id) },
      ...leaves,
    ]);
    const tooLarge = basicWidget([{ id: 'root', component: 'Text', text: { '@path': '/a' } }], {
      a: 'x'.repeat(1024),
      ...Object.fromEntries(
        Array.from({ length: 24 }, (_, index) => [`f${index}`, 'y'.repeat(1024)])
      ),
    });
    const unknownComponent: unknown = JSON.parse(
      '{"publicationId":"p","fallback":"f","surface":{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json","components":[{"id":"root","component":"Image","url":"https://example.com/x.png"}]}}}'
    );
    const protoKey: unknown = JSON.parse(
      '{"publicationId":"p","fallback":"f","surface":{"version":"1.0","createSurface":{"surfaceId":"s","catalogId":"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json","components":[{"id":"root","component":"Text","text":{"@path":"/__proto__"}}],"dataModel":{"__proto__":"polluted"}}}}'
    );

    for (const widget of [tooMany, tooLarge, unknownComponent, protoKey]) {
      expect(WidgetPublicationSchema.safeParse(widget).success).toBe(false);
    }
  });

  it('renders a widget row read back from an archived transcript', async () => {
    const row = ArchivedChatMessageSchema.parse(JSON.parse(archivedWidgetRow));
    if (row.message?.type !== 'widget_surface') {
      throw new Error('Expected an archived widget row');
    }
    await checkRender(<WidgetSurfaceRenderer widget={row.message.widget} />, (container) => {
      const surface = within(container).getByRole('region', { name: 'Agent widget' });
      expect(renderedText(surface)).toEqual([
        { text: 'Agent widget', caption: true },
        { text: 'Chat test run', caption: false },
        { text: '42 passed · 2 failed · 18 seconds', caption: false },
        { text: '42 passed', caption: true },
        { text: '2 failed', caption: true },
      ]);
    });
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
