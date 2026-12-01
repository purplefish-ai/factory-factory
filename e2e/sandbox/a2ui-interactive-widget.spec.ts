import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { selectedChatTab, sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox } from './sandbox';

test.skip(process.env.FF_A2UI_SPIKE !== '1', 'Enable sandbox widget publication for this proof.');

test.use({ viewport: { width: 1280, height: 800 } });

for (const provider of ['Codex', 'Claude'] as const) {
  test(`${provider} publishes an interactive card that drafts into the active composer`, async ({
    page,
  }) => {
    await openBoard(page, readSandbox());
    const prefix = `widgetreview${provider.toLowerCase()}`;
    const conversation = await launchWorkspace(
      page,
      `${prefix} interactive widget`,
      new RegExp(`^${prefix}[- ]`, 'i'),
      { provider }
    );
    await sendMessage(page, 'Review the latest chat test results.');
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible({ timeout: 120_000 });

    const widget = conversation.getByTestId('agent-widget-surface');
    await expect(widget.getByRole('heading', { name: 'Chat test results' })).toBeVisible();
    await expect(widget.getByText('Widget catalog')).toHaveCount(0);
    await widget.getByRole('button', { name: 'All suites (3)' }).click();
    await expect(widget.getByText('Widget catalog')).toBeVisible();
    await widget.getByRole('button', { name: 'Failures (2)' }).click();
    await expect(widget.getByText('Widget catalog')).toHaveCount(0);
    await widget.getByRole('button', { name: 'Transcript replay' }).click();
    await expect(widget.getByText('Expected one assistant row after replay.')).toBeVisible();
    await widget.getByRole('checkbox', { name: 'Select Transcript replay' }).check();
    await widget.getByRole('checkbox', { name: 'Select Queue recovery' }).check();

    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Keep the existing note for the agent.');
    await widget.getByRole('button', { name: 'Draft investigation' }).click();
    await expect(composer).toHaveValue(
      /^Keep the existing note for the agent\.\n\n.*Transcript replay.*Queue recovery/s
    );
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible();

    await composer.fill('');
    await widget.getByRole('button', { name: 'Draft rerun' }).click();
    await expect(composer).toHaveValue(/^Rerun.*Transcript replay.*Queue recovery/is);
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible();

    if (provider === 'Codex') {
      const directory = resolve(import.meta.dirname, '../../.context/verify');
      mkdirSync(directory, { recursive: true });
      const toolsToggle = page.getByRole('button', { name: 'Hide right panel' });
      if (await toolsToggle.isVisible()) {
        await toolsToggle.click();
        await expect(page.getByRole('tablist', { name: 'Workspace tools' })).toHaveCount(0);
      }
      const dismiss = page.getByRole('button', { name: 'Dismiss', exact: true });
      if (await dismiss.isVisible()) {
        await dismiss.click();
      }
      await page.screenshot({
        path: resolve(directory, 'a2ui-interactive-chat.png'),
        animations: 'disabled',
      });
    }
  });
}
