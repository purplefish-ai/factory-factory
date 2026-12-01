import { expect, it } from 'vitest';
import type { ChatMessage } from '@/shared/acp-protocol';
import { A2UI_BASIC_CATALOG_ID } from '@/shared/acp-protocol/protocol/widget-surface';
import {
  isLocalTranscriptMessage,
  survivesProviderIdentityRollover,
} from './session-local-transcript';

it('treats widget rows as local to their provider conversation', () => {
  const row: ChatMessage = {
    id: 'widget:report',
    source: 'agent',
    order: 1,
    timestamp: '2026-12-01T00:00:00.000Z',
    message: {
      type: 'widget_surface',
      widget: {
        publicationId: 'report',
        fallback: 'Tests passed',
        surface: {
          version: '1.0',
          createSurface: {
            surfaceId: 'report',
            catalogId: A2UI_BASIC_CATALOG_ID,
            components: [{ id: 'root', component: 'Text', text: 'Tests passed' }],
          },
        },
      },
    },
  };

  expect(isLocalTranscriptMessage(row)).toBe(true);
  expect(survivesProviderIdentityRollover(row)).toBe(false);
});
