import { describe, expect, it } from 'vitest';
import { ArchivedChatMessageSchema } from './archived-message-schema';
import { SessionDeltaEventSchema } from './chat-server-message-schema';
import { A2UI_BASIC_CATALOG_ID, WidgetPublicationSchema } from './widget-surface';

const publication = {
  publicationId: 'test-run',
  fallback: '42 tests passed.',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'test-results',
      catalogId: A2UI_BASIC_CATALOG_ID,
      components: [
        { id: 'root', component: 'Column', children: ['result'] },
        { id: 'result', component: 'Text', text: { '@path': '/summary' } },
      ],
      dataModel: { summary: '42 tests passed.' },
    },
  },
};

const failedSuite = {
  id: 'replay',
  name: 'Transcript replay',
  passed: 18,
  failed: 1,
  durationMs: 8200,
  failure: {
    test: 'restores a streamed message after reconnect',
    detail: 'Expected one assistant row. Found two.',
  },
};

const passingSuite = {
  id: 'catalog',
  name: 'Widget catalog',
  passed: 24,
  failed: 0,
  durationMs: 3100,
};

const testRunReview = {
  id: 'root',
  component: 'TestRunReview',
  title: 'Chat test results',
  command: 'pnpm test',
  durationMs: 18_000,
  suites: [failedSuite, passingSuite],
};

const testRunPublication = {
  publicationId: 'test-run-review',
  fallback: 'Chat tests: 42 passed and 1 failed.',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'chat-test-review',
      catalogId: 'urn:factory-factory:widgets:test-run-review:v1',
      components: [testRunReview],
    },
  },
};

describe('widget publication', () => {
  it.each([
    { catalog: 'Basic', input: publication },
    { catalog: 'TestRunReview', input: testRunPublication },
  ])('keeps the $catalog surface in live events and archived rows', ({ input }) => {
    const data = { type: 'widget_surface', widget: input };
    const delta = { type: 'agent_message', data, messageId: 'widget:test-results', order: 2 };
    const archived = {
      id: delta.messageId,
      source: 'agent',
      order: delta.order,
      timestamp: '2026-12-01T00:00:00.000Z',
      message: data,
    };

    expect(WidgetPublicationSchema.parse(input)).toEqual(input);
    expect(SessionDeltaEventSchema.parse(delta)).toEqual(delta);
    expect(ArchivedChatMessageSchema.parse(archived)).toEqual(archived);
  });

  it.each([
    ['wrong catalog', { catalogId: 'https://example.com/other' }],
    ['missing data binding', { dataModel: { unrelated: 'summary' } }],
    ['reserved model key', { dataModel: { summary: 'ok', constructor: 'no' } }],
    ['prototype model key', { dataModel: { summary: 'ok', prototype: 'no' } }],
    ['unknown field', { sendDataModel: true }],
    [
      'an unsupported Image component',
      { components: [{ id: 'root', component: 'Image', url: 'https://example.com' }] },
    ],
    [
      'a URL property on a supported Text component',
      {
        components: [
          { id: 'root', component: 'Text', text: 'Example', url: 'https://example.com' },
        ],
      },
    ],
    ['cycle', { components: [{ id: 'root', component: 'Column', children: ['root'] }] }],
    ['missing child', { components: [{ id: 'root', component: 'Card', child: 'missing' }] }],
    [
      'duplicate id',
      {
        components: [
          { id: 'root', component: 'Text', text: 'A' },
          { id: 'root', component: 'Text', text: 'B' },
        ],
      },
    ],
    [
      'disconnected node',
      {
        components: [
          { id: 'root', component: 'Text', text: 'A' },
          { id: 'unreachable', component: 'Text', text: 'B' },
        ],
      },
    ],
    [
      'shared child',
      {
        components: [
          { id: 'root', component: 'Row', children: ['text', 'text'] },
          { id: 'text', component: 'Text', text: 'A' },
        ],
      },
    ],
  ])('rejects %s', (_name, patch) => {
    const surface = {
      ...publication.surface,
      createSurface: { ...publication.surface.createSurface, ...patch },
    };
    expect(WidgetPublicationSchema.safeParse({ ...publication, surface }).success).toBe(false);
  });

  it('rejects excessive depth', () => {
    const ids = ['root', ...Array.from({ length: 12 }, (_, index) => `card-${index}`)];
    const components = ids.map((id, index) =>
      ids[index + 1]
        ? { id, component: 'Card', child: ids[index + 1] }
        : { id, component: 'Text', text: 'Deep leaf' }
    );
    const surface = {
      ...publication.surface,
      createSurface: { ...publication.surface.createSurface, components },
    };

    expect(WidgetPublicationSchema.safeParse({ ...publication, surface }).success).toBe(false);
  });

  it('caps the serialized UTF-8 size of valid-looking fields', () => {
    const dataModel = Object.fromEntries(
      Array.from({ length: 14 }, (_, index) => [`field-${index}`, '✓'.repeat(700)])
    );
    dataModel.summary = 'Valid summary.';
    const surface = {
      ...publication.surface,
      createSurface: { ...publication.surface.createSurface, dataModel },
    };

    expect(WidgetPublicationSchema.safeParse({ ...publication, surface }).success).toBe(false);
  });
});

describe('TestRunReview surface', () => {
  it('accepts the maximum suite count, test counts, and durations', () => {
    const suites = Array.from({ length: 12 }, (_, index) => ({
      ...failedSuite,
      id: `suite-${index}`,
      passed: 100_000,
      failed: 100_000,
      durationMs: 86_400_000,
    }));
    const input = {
      ...testRunPublication,
      surface: {
        ...testRunPublication.surface,
        createSurface: {
          ...testRunPublication.surface.createSurface,
          components: [{ ...testRunReview, durationMs: 86_400_000, suites }],
        },
      },
    };

    expect(WidgetPublicationSchema.parse(input)).toEqual(input);
  });

  it.each([
    { name: 'an empty suite list', suites: [] },
    { name: 'duplicate suite IDs', suites: [failedSuite, failedSuite] },
    {
      name: 'too many suites',
      suites: Array.from({ length: 13 }, (_, index) => ({ ...passingSuite, id: `suite-${index}` })),
    },
    { name: 'negative counts', suites: [{ ...passingSuite, passed: -1 }] },
    { name: 'fractional counts', suites: [{ ...passingSuite, failed: 0.5 }] },
    { name: 'unbounded counts', suites: [{ ...passingSuite, failed: 100_001 }] },
    { name: 'non-finite durations', suites: [{ ...passingSuite, durationMs: Infinity }] },
    { name: 'overlong durations', suites: [{ ...passingSuite, durationMs: 86_400_001 }] },
    { name: 'failure details on passing suites', suites: [{ ...failedSuite, failed: 0 }] },
    { name: 'agent-defined actions', suites: [{ ...failedSuite, action: 'execute' }] },
    {
      name: 'an oversized UTF-8 payload',
      suites: Array.from({ length: 12 }, (_, index) => ({
        ...failedSuite,
        id: `suite-${index}`,
        failure: { ...failedSuite.failure, detail: '✓'.repeat(1024) },
      })),
    },
  ])('rejects $name', ({ suites }) => {
    const surface = {
      ...testRunPublication.surface,
      createSurface: {
        ...testRunPublication.surface.createSurface,
        components: [{ ...testRunReview, suites }],
      },
    };
    expect(WidgetPublicationSchema.safeParse({ ...testRunPublication, surface }).success).toBe(
      false
    );
  });

  it.each([
    { name: 'multiple components', components: [testRunReview, testRunReview] },
    { name: 'a non-root component', components: [{ ...testRunReview, id: 'child' }] },
    { name: 'a Basic component', components: [{ id: 'root', component: 'Text', text: 'Results' }] },
    { name: 'a renderer function', components: [{ ...testRunReview, action: 'execute' }] },
  ])('rejects $name in the TestRunReview catalog', ({ components }) => {
    const surface = {
      ...testRunPublication.surface,
      createSurface: { ...testRunPublication.surface.createSurface, components },
    };
    expect(WidgetPublicationSchema.safeParse({ ...testRunPublication, surface }).success).toBe(
      false
    );
  });
});
