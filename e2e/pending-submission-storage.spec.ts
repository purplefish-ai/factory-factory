import { test, expect } from '@playwright/test';

declare global {
  interface Window {
    pendingStorage: typeof import('../src/client/features/chat/pending-submission-storage');
  }
}

test('pending prompts retain submission order, skip corrupt frames and delete within one backend', async ({
  page,
}) => {
  await page.route('**/__pending-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<script type="module">
          import * as storage from '/src/client/features/chat/pending-submission-storage.ts';
          window.pendingStorage = storage;
        </script>`,
    })
  );
  await page.goto('/__pending-test');
  const result = await page.evaluate(async () => {
    const { pendingStore, discardPendingSession } = window.pendingStorage;
    const save = (scope: string, id: string) =>
      pendingStore.write(scope, 'session', { type: 'queue_message', id, text: 'draft' });
    await save('one', 'z');
    await save('one', 'a');
    await save('two', 'z');
    // Simulate a row that fails validation on a later read.
    await save('one', '');
    let invalid = false;
    const list = async (scope: string) =>
      (
        await pendingStore.list(scope, 'session', () => {
          invalid = true;
        })
      ).map((row) => row.id);
    const before = await list('one');
    await discardPendingSession('one', 'session');
    return { before, invalid, after: await list('one'), other: await list('two') };
  });
  expect(result).toEqual({ before: ['z', 'a'], invalid: true, after: [], other: ['z'] });
});
