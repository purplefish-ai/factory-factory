import { expect, test } from '@playwright/test';
import { selectedChatTab, sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, releaseGate, reply } from './sandbox';

test('page in sidebar order from the composer, keep drafts and visit a question', async ({
  page,
}) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Keyfinch first', /Keyfinch/i);
  const idle = selectedChatTab(page, /^(Idle|Stopped)\b/);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const first = page.url();
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await launchWorkspace(page, 'Keyheron second', /Keyheron/i);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const second = page.url();
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const finch = page.getByRole('link', { name: /Keyfinch/i });
  const heron = page.getByRole('link', { name: /Keyheron/i });
  // Force the target below the fold even in a freshly seeded project.
  await page.addStyleTag({ content: '[data-sidebar="content"] { max-height: 100px }' });
  await page.locator('[data-sidebar="content"]').evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(composer).toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page).toHaveURL(first);
  await expect(finch).toBeInViewport();
  await expect(composer).toBeFocused();
  await page.keyboard.type('Draft one');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(composer).toHaveValue('Draft one');
  expect(
    await composer.evaluate((node: HTMLTextAreaElement) => node.selectionStart < node.selectionEnd)
  ).toBe(true);
  await page.keyboard.press('Escape');
  await expect(composer).not.toBeFocused();
  await page.keyboard.press('/');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(page).toHaveURL(second);
  await expect(composer).toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page).toHaveURL(first);
  await expect(composer).toHaveValue('Draft one');
  await sendMessage(page, 'ff-scenario:async-question');
  await expect(page.getByRole('form')).toBeVisible({ timeout: 30_000 });
  await expect(finch).toHaveAttribute('href', /&request=/);

  // Hold a turn in Working between the question in Needs attention and Heron in Done.
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const conversation = await launchWorkspace(page, 'Keywren third', /Keywren/i);
  await sendMessage(page, 'ff-scenario:gated-stream:keywren');
  await expect(reply(conversation, 'Waiting at gate keywren.')).toBeVisible();
  const wren = page.getByRole('link', { name: /Keywren/i });
  await finch.click();
  await expect(page.getByRole('form')).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(wren).toHaveAttribute('aria-current', 'page');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(wren).toHaveAttribute('aria-current', 'page');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(finch).toHaveAttribute('aria-current', 'page');
  releaseGate(sandbox, 'keywren');

  await heron.click();
  await expect(composer).toBeFocused();
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await expect(page.getByRole('form')).toBeFocused();
  await expect(finch).toHaveAttribute('aria-current', 'page');
  await heron.click();
  await sendMessage(page, 'ff-scenario:permission-request');
  await expect(heron).toHaveAttribute('href', /&request=/);
  await heron.click();
  const permission = page.getByRole('alertdialog');
  await expect(permission).toBeFocused();
  // Their order reverses when both move from recent-first Done to oldest-first Needs attention.
  await page.keyboard.press('Shift+ArrowUp');
  await expect(finch).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('form')).toBeFocused();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await expect(permission).toBeFocused();
  await permission.getByRole('button', { name: 'No, continue without running it' }).click();
  await expect(idle).toBeVisible({ timeout: 30_000 });
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await finch.click();
  await page.getByRole('radio', { name: 'Approve wording', exact: true }).check();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(idle).toBeVisible({ timeout: 30_000 });
  await expect(finch).toHaveAttribute('aria-current', 'page');
});
