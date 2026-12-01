import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Locator, test } from '@playwright/test';
import { ensureBackendRunning, killBackend, restartBackend } from '../support/backend-process';
import { expectChatReloaded, expectNoReload, markPage, trackSockets } from '../support/no-reload';
import { selectedChatTab, sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

const screenshotDirectory = resolve(import.meta.dirname, '../../.context/verify');
const introduction = 'I ran the chat suite.';
const conclusion = 'Two failures need attention.';

function transcriptPosition(locator: Locator) {
  return locator.evaluate((element) => {
    const row = element.closest('[data-transcript-key]');
    if (!row) {
      throw new Error('Expected a virtual transcript row');
    }
    return {
      id: row.getAttribute('data-transcript-key'),
      index: Number(row.getAttribute('data-index')),
    };
  });
}

test.skip(process.env.FF_A2UI_SPIKE !== '1', 'Enable the A2UI prototype to run this proof.');

test.use({ viewport: { width: 1280, height: 720 } });

test.afterEach(async () => {
  await ensureBackendRunning();
});

for (const provider of ['Codex', 'Claude'] as const) {
  test(`${provider} publishes a widget that keeps its transcript position after a server crash`, async ({
    page,
  }) => {
    const sandbox = readSandbox();
    await openBoard(page, sandbox);
    const workspace = `${provider} chat test report`;
    const conversation = await launchWorkspace(
      page,
      workspace,
      new RegExp(`^${provider}[- ]`, 'i'),
      {
        provider,
      }
    );
    const widget = conversation.getByTestId('agent-widget-surface');
    const beforeWidget = reply(conversation, introduction);
    const afterWidget = reply(conversation, conclusion);

    const assertWidget = async () => {
      await expect(widget).toHaveCount(1, { timeout: 15_000 });
      await expect(widget.getByText('Chat test run', { exact: true })).toBeVisible();
      await expect(
        widget.getByText('42 passed · 2 failed · 18 seconds', { exact: true })
      ).toBeVisible();
      await expect(beforeWidget).toBeVisible();
      await expect(afterWidget).toBeVisible();
      const [before, current, after] = await Promise.all(
        [beforeWidget, widget, afterWidget].map(transcriptPosition)
      );
      expect(current.id).toBeTruthy();
      expect(before.index).toBeLessThan(current.index);
      expect(current.index).toBeLessThan(after.index);
      return current.id;
    };

    await sendMessage(page, 'Show the latest chat test results.');
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible({ timeout: 120_000 });
    const widgetRowId = await assertWidget();

    mkdirSync(screenshotDirectory, { recursive: true });
    const screenshot = provider === 'Codex' ? 'a2ui-chat.png' : 'a2ui-chat-claude.png';
    await page.getByRole('button', { name: 'Hide right panel' }).click();
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(page.getByRole('tablist', { name: 'Workspace tools' })).toHaveCount(0);
    await page.screenshot({
      path: resolve(screenshotDirectory, screenshot),
      animations: 'disabled',
    });

    const sockets = trackSockets(page);
    const mark = await markPage(page);
    expect(await killBackend('SIGKILL')).toMatchObject({ lastExit: { signal: 'SIGKILL' } });
    await restartBackend();
    await expectChatReloaded(sockets, 0);
    expect(await assertWidget()).toBe(widgetRowId);
    await expectNoReload(page, mark);

    const opened = sockets.opened('/chat');
    await page.reload();
    await expectChatReloaded(sockets, opened);
    expect(await assertWidget()).toBe(widgetRowId);
  });
}
