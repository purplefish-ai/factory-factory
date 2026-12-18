import { expect, test, type WebSocketRoute } from '@playwright/test';
import { expectNoReload, markPage } from '../support/no-reload';
import { openBoard, readSandbox } from './sandbox';

test('the board replaces a silent socket while the backend still answers HTTP', async ({
  page,
}) => {
  // Drop inbound frames on just the established connection, including pong replies.
  // A new connection can get its full baseline from the same server.
  let current: WebSocketRoute | undefined;
  let stalled: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/snapshots\?/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      if (socket === stalled) {
        return;
      }
      if (typeof message === 'string' && message.includes('"snapshot_full"')) {
        current = socket;
      }
      socket.send(message);
    });
  });
  await openBoard(page, readSandbox());
  await expect.poll(() => current, { timeout: 60_000 }).toBeDefined();
  const marker = await markPage(page);
  const banner = page.getByTestId('connection-banner-reconnecting');
  const health = page.waitForResponse('**/health', { timeout: 25_000 });
  stalled = current;
  const response = await health;
  expect(await response.json()).toMatchObject({ status: 'ok', service: 'factoryfactory-backend' });
  await expect(banner).toHaveAttribute('data-state', 'unresponsive');
  // Only the replacement gets frames again. The original would otherwise
  // stay open for another 26 seconds after the missed reply.
  await expect.poll(() => current !== stalled, { timeout: 15_000 }).toBe(true);
  await expect(banner).toHaveCount(0);
  await expectNoReload(page, marker);
});
