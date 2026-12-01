import {
  A2UI_TEST_RUN_CATALOG_ID,
  type WidgetPublication,
} from '@/shared/acp-protocol/protocol/widget-surface';

export const testRunReviewWidget = {
  publicationId: 'chat-test-review',
  fallback: 'Chat test results. 42 passed, 2 failed in 18 seconds.',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'chat-test-review',
      catalogId: A2UI_TEST_RUN_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'TestRunReview',
          title: 'Chat test results',
          command: 'pnpm test',
          durationMs: 18_000,
          suites: [
            {
              id: 'replay',
              name: 'Transcript replay',
              passed: 18,
              failed: 1,
              durationMs: 8200,
              failure: {
                test: 'restores a streamed message after reconnect',
                detail: 'Expected one assistant row after replay. Found two rows with the same ID.',
              },
            },
            {
              id: 'queue',
              name: 'Queue recovery',
              passed: 8,
              failed: 1,
              durationMs: 6700,
              failure: {
                test: 'preserves FIFO order when restoring a queued turn',
                detail: 'Expected the older prompt first. The recovered queue reversed the order.',
              },
            },
            { id: 'catalog', name: 'Widget catalog', passed: 16, failed: 0, durationMs: 3100 },
          ],
        },
      ],
    },
  },
} satisfies WidgetPublication;
