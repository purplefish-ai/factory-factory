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

describe('widget publication', () => {
  it('keeps the validated surface in both live agent events and archived transcript rows', () => {
    const data = { type: 'widget_surface', widget: WidgetPublicationSchema.parse(publication) };
    const delta = { type: 'agent_message', data, messageId: 'widget:test-results', order: 2 };
    const archived = {
      id: delta.messageId,
      source: 'agent',
      order: delta.order,
      timestamp: '2026-12-01T00:00:00.000Z',
      message: data,
    };

    expect(SessionDeltaEventSchema.parse(delta)).toEqual(delta);
    expect(ArchivedChatMessageSchema.parse(archived)).toEqual(archived);
  });

  it.each([
    ['wrong catalog', { catalogId: 'https://example.com/other' }],
    ['missing data binding', { dataModel: { unrelated: 'summary' } }],
    ['reserved model key', { dataModel: { summary: 'ok', constructor: 'no' } }],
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
