import { describe, expect, it } from 'vitest';
import {
  A2UI_BASIC_CATALOG_ID,
  A2UI_TEST_RUN_CATALOG_ID,
  WIDGET_MAX_COMPONENTS,
  WIDGET_MAX_DEPTH,
  type WidgetSurface,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { testRunReviewWidget } from './widget-surface-renderer.story-fixtures';
import { readBinding, resolveWidgetSurface } from './widget-surface-tree';

type BasicSurface = Extract<
  WidgetSurface['createSurface'],
  { catalogId: typeof A2UI_BASIC_CATALOG_ID }
>;

function basic(
  components: BasicSurface['components'],
  dataModel?: BasicSurface['dataModel']
): WidgetSurface {
  return {
    version: '1.0',
    createSurface: {
      surfaceId: 'surface',
      catalogId: A2UI_BASIC_CATALOG_ID,
      components,
      ...(dataModel ? { dataModel } : {}),
    },
  };
}

/** A Column chain `root → c1 → … → c(depth-1)` ending in a Text: `depth` levels in total. */
function chain(depth: number): BasicSurface['components'] {
  const ids = Array.from({ length: depth }, (_, index) => (index === 0 ? 'root' : `c${index}`));
  return ids.map((id, index) => {
    const next = ids[index + 1];
    return next
      ? { id, component: 'Column' as const, children: [next] }
      : { id, component: 'Text' as const, text: 'leaf' };
  });
}

describe('readBinding', () => {
  it('reads own string values by a single top-level path', () => {
    expect(readBinding({ summary: '42 passed' }, '/summary')).toBe('42 passed');
    expect(readBinding({ summary: '' }, '/summary')).toBe('');
  });

  it('never reads inherited, reserved or accessor properties', () => {
    const inherited: Record<string, string> = {};
    Object.setPrototypeOf(inherited, { summary: 'inherited' });
    expect(readBinding(inherited, '/summary')).toBeUndefined();
    expect(readBinding({}, '/constructor')).toBeUndefined();
    expect(readBinding({}, '/toString')).toBeUndefined();
    expect(readBinding({}, '/__proto__')).toBeUndefined();

    const own: Record<string, string> = {};
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      Object.defineProperty(own, key, { value: `own ${key}`, enumerable: true });
      expect(readBinding(own, `/${key}`)).toBeUndefined();
    }

    let reads = 0;
    const accessor: Record<string, string> = {};
    Object.defineProperty(accessor, 'summary', {
      enumerable: true,
      get: () => {
        reads += 1;
        return 'from a getter';
      },
    });
    expect(readBinding(accessor, '/summary')).toBeUndefined();
    expect(reads).toBe(0);
  });

  it('rejects nested, relative and missing paths and non-string values', () => {
    expect(readBinding({ a: 'x' }, '/a/b')).toBeUndefined();
    expect(readBinding({ a: 'x' }, 'a')).toBeUndefined();
    expect(readBinding({ a: 'x' }, '/')).toBeUndefined();
    expect(readBinding({ a: 'x' }, '/missing')).toBeUndefined();
    expect(readBinding(undefined, '/a')).toBeUndefined();
    const numeric: Record<string, string> = {};
    Object.defineProperty(numeric, 'a', { value: 42, enumerable: true });
    expect(readBinding(numeric, '/a')).toBeUndefined();
  });
});

describe('resolveWidgetSurface', () => {
  it('resolves nested layout from root with bindings and variants', () => {
    const resolved = resolveWidgetSurface(
      basic(
        [
          { id: 'title', component: 'Text', text: 'Chat test run' },
          { id: 'root', component: 'Card', child: 'content' },
          { id: 'content', component: 'Column', children: ['title', 'totals'] },
          { id: 'totals', component: 'Row', children: ['passed', 'failed'] },
          { id: 'passed', component: 'Text', variant: 'caption', text: { '@path': '/passed' } },
          { id: 'failed', component: 'Text', variant: 'body', text: '2 failed' },
        ],
        { passed: '42 passed' }
      )
    );

    expect(resolved).toEqual({
      kind: 'basic',
      root: {
        id: 'root',
        kind: 'Card',
        child: {
          id: 'content',
          kind: 'Column',
          children: [
            { id: 'title', kind: 'Text', text: 'Chat test run', caption: false },
            {
              id: 'totals',
              kind: 'Row',
              children: [
                { id: 'passed', kind: 'Text', text: '42 passed', caption: true },
                { id: 'failed', kind: 'Text', text: '2 failed', caption: false },
              ],
            },
          ],
        },
      },
    });
  });

  it('accepts a tree at the depth limit and rejects one level deeper', () => {
    expect(resolveWidgetSurface(basic(chain(WIDGET_MAX_DEPTH)))).toMatchObject({ kind: 'basic' });
    expect(resolveWidgetSurface(basic(chain(WIDGET_MAX_DEPTH + 1)))).toBeUndefined();
  });

  it('rejects more components than the limit', () => {
    const leaves = Array.from({ length: WIDGET_MAX_COMPONENTS }, (_, index) => ({
      id: `t${index}`,
      component: 'Text' as const,
      text: `${index}`,
    }));
    const columnOf = (children: typeof leaves) => ({
      id: 'root',
      component: 'Column' as const,
      children: children.map(({ id }) => id),
    });
    const atLimit = leaves.slice(1);
    expect(resolveWidgetSurface(basic([columnOf(atLimit), ...atLimit]))).toMatchObject({
      kind: 'basic',
    });
    expect(resolveWidgetSurface(basic([columnOf(leaves), ...leaves]))).toBeUndefined();
  });

  it.each<[string, BasicSurface['components'], BasicSurface['dataModel']?]>([
    ['no root', [{ id: 'other', component: 'Text', text: 'x' }]],
    ['a missing child', [{ id: 'root', component: 'Card', child: 'missing' }]],
    [
      'a cycle',
      [
        { id: 'root', component: 'Column', children: ['a'] },
        { id: 'a', component: 'Card', child: 'root' },
      ],
    ],
    [
      'a shared child',
      [
        { id: 'root', component: 'Row', children: ['a', 'a'] },
        { id: 'a', component: 'Text', text: 'x' },
      ],
    ],
    [
      'duplicate ids',
      [
        { id: 'root', component: 'Text', text: 'first' },
        { id: 'root', component: 'Text', text: 'second' },
      ],
    ],
    ['a missing binding', [{ id: 'root', component: 'Text', text: { '@path': '/missing' } }], {}],
    [
      'a prototype binding',
      [{ id: 'root', component: 'Text', text: { '@path': '/constructor' } }],
      { summary: 'x' },
    ],
  ])('rejects a surface with %s', (_name, components, dataModel) => {
    expect(resolveWidgetSurface(basic(components, dataModel))).toBeUndefined();
  });

  it('rejects an unknown component type that bypassed the schema', () => {
    const unknown: BasicSurface['components'][number] = {
      id: 'root',
      component: 'Text',
      text: 'x',
    };
    // Simulates data that skipped validation; the schema itself rejects this type.
    Object.defineProperty(unknown, 'component', { value: 'Image' });
    expect(resolveWidgetSurface(basic([unknown]))).toBeUndefined();
  });

  it('resolves the test run card and rejects an invalid report', () => {
    const { surface } = testRunReviewWidget;
    const [report] = surface.createSurface.components;
    if (!report) {
      throw new Error('Missing test run fixture');
    }
    expect(resolveWidgetSurface(surface)).toEqual({ kind: 'test-run', report });

    expect(
      resolveWidgetSurface({
        version: '1.0',
        createSurface: {
          surfaceId: 'review',
          catalogId: A2UI_TEST_RUN_CATALOG_ID,
          components: [{ ...report, suites: [] }],
        },
      })
    ).toBeUndefined();
  });
});
