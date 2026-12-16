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
  const first = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await launchWorkspace(page, 'Keyheron second', /Keyheron/i);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const second = new URL(page.url()).pathname;
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const finch = page.getByRole('link', { name: /Keyfinch/i });
  const heron = page.getByRole('link', { name: /Keyheron/i });
  // Answers enter Done newest first, with links to the replies.
  const sidebar = page.locator('[data-sidebar="content"]');
  await expect(heron).toHaveAttribute('href', /&message=/);
  await sidebar.getByRole('button', { name: 'Done', exact: true }).click();
  await composer.focus();
  await expect(finch).toHaveAttribute('href', /&message=/);
  await expect(heron).toHaveAttribute('href', /&message=/);
  // Force the target below the fold even in a freshly seeded project.
  await page.addStyleTag({ content: '[data-sidebar="content"] { max-height: 100px }' });
  await page.locator('[data-sidebar="content"]').evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(composer).toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  await expect(page).toHaveURL((url) => url.pathname === first && url.searchParams.has('message'));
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
  // Collapsing the sidebar gives Option arrows back to the editor.
  const resizeSidebar = page.getByRole('button', { name: 'Resize sidebar' });
  await page.keyboard.press('Control+b');
  await expect(resizeSidebar).toHaveCount(0);
  await page.keyboard.press('Alt+ArrowUp');
  await expect(finch).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Control+b');
  await expect(resizeSidebar).toBeVisible();
  // Option arrows must keep working both while editing and after a draft is restored.
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page).toHaveURL((url) => url.pathname === second && url.searchParams.has('message'));
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await expect(composer).toBeFocused();
  await page.getByRole('tab', { name: 'Terminal 1', exact: true }).click();
  await page.getByRole('application', { name: 'Terminal' }).click();
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page).toHaveURL((url) => url.pathname === first && url.searchParams.has('message'));
  await expect(composer).toHaveValue('Draft one');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(composer).toHaveValue('Draft one');
  await sendMessage(page, 'ff-scenario:async-question');
  await expect(page.getByRole('form')).toBeVisible({ timeout: 30_000 });
  await expect(finch).toHaveAttribute('href', /&request=/);

  // Hold a turn in Working between the question in Needs attention and Heron in Done.
  await sidebar.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(heron).toHaveCount(0);
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const conversation = await launchWorkspace(page, 'Keywren third', /Keywren/i);
  await sendMessage(page, 'ff-scenario:gated-stream:keywren');
  await expect(reply(conversation, 'Waiting at gate keywren.')).toBeVisible();
  const wren = page.getByRole('link', { name: /Keywren/i });
  await finch.click();
  await expect(page.getByRole('form')).toBeFocused();
  await page.getByRole('radio', { name: 'Approve wording', exact: true }).focus();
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
  // A second press may arrive before the intermediate workspace renders.
  await page.keyboard.down('Alt');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.up('Alt');
  await expect(finch).toHaveAttribute('aria-current', 'page');
  await sidebar.getByRole('button', { name: 'Done', exact: true }).click();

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
  // Both live requests are ordered by the time they were made.
  await page.keyboard.press('Alt+Shift+ArrowUp');
  await expect(finch).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('form')).toBeFocused();
  await page.keyboard.press('Alt+Shift+ArrowDown');
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await expect(permission).toBeFocused();
  releaseGate(sandbox, 'keywren');
  await permission.getByRole('button', { name: 'No, continue without running it' }).click();
  await expect(idle).toBeVisible({ timeout: 30_000 });
  await expect(heron).toHaveAttribute('aria-current', 'page');
  await finch.click();
  await page.getByRole('radio', { name: 'Approve wording', exact: true }).check();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(idle).toBeVisible({ timeout: 30_000 });
  await expect(finch).toHaveAttribute('aria-current', 'page');
});
