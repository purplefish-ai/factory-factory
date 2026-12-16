import { expect, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox } from './sandbox';
import { openWorkspaceId } from './worktrees';

test('an attention card identifies the next step and opens the owning question', async ({
  page,
}) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Actionlark review', /actionlark/i);
  const id = openWorkspaceId(page);
  await sendMessage(page, 'ff-scenario:async-question');
  await expect(page.getByRole('form')).toBeVisible({ timeout: 30_000 });
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  const card = page.getByRole('main').locator(`[data-workspace-id="${id}"]`);
  await expect(card.getByText('Your turn')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Mark done' })).toHaveCount(0);
  const answer = card.getByRole('link', { name: 'Answer', exact: true });
  await expect(answer).toHaveAttribute('href', /\?session=.+&request=.+/);
  await answer.click();
  await expect(page.getByRole('form')).toBeFocused();
  await page.getByRole('radio', { name: 'Approve wording', exact: true }).check();
  await page.getByRole('button', { name: 'Submit', exact: true }).click();
  await expect(page.getByRole('form')).toHaveCount(0);
});
