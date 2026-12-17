import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

test.use({ viewport: { width: 1280, height: 800 } });

async function checkEmptyPrMenu(page: Page) {
  const name = /^Pull requests and updates/;
  const trigger = page.getByRole('button', { name });
  await trigger.click();
  const menu = page.getByRole('menu', { name });
  await expect(menu.getByText('No PRs yet')).toBeVisible();
  // The menu can render before it takes keyboard focus. While open it hides the chat tabs.
  await expect(menu).toBeFocused();
  await menu.press('Escape');
  await expect(menu).toBeHidden();
  return trigger;
}

for (const provider of ['Codex', 'Claude'] as const) {
  test(`${provider} registers a PR through Workspace MCP and shows it in the PR menu`, async ({
    page,
  }) => {
    const prNumber = provider === 'Codex' ? 42 : 43;
    const url = `https://github.com/sandbox-fixture/another-repository/pull/${prNumber}`;
    await openBoard(page, readSandbox());
    const prefix = `prtools${provider.toLowerCase()}`;
    const conversation = await launchWorkspace(
      page,
      `${prefix} verify pull request tools`,
      new RegExp(`^${prefix}[- ]`, 'i'),
      { provider }
    );

    const prMenu = await checkEmptyPrMenu(page);

    await sendMessage(
      page,
      `Register the pull request I created. ff-scenario:workspace-pr:${prNumber}`
    );
    await expect(
      reply(conversation, `Registered and verified pull request #${prNumber}.`)
    ).toBeVisible({
      timeout: 60_000,
    });

    await prMenu.click();
    const row = page.getByRole('menuitem', { name: /sandbox-fixture\/another-repository/ });
    await expect(row).toBeVisible();
    await row.hover();
    await expect(page.getByRole('menuitem', { name: 'Open on GitHub' })).toHaveAttribute(
      'href',
      url
    );

    const evidence = resolve(import.meta.dirname, '../../.context/verify');
    mkdirSync(evidence, { recursive: true });
    await page.screenshot({
      path: resolve(evidence, `workspace-pr-tools-${provider.toLowerCase()}.png`),
    });
  });
}

test('a Claude owning session can register the exact PR URL returned by its native subagent', async ({
  page,
}) => {
  const number = 44;
  const url = `https://github.com/sandbox-fixture/another-repository/pull/${number}`;
  await openBoard(page, readSandbox());
  const conversation = await launchWorkspace(
    page,
    'prtoolsfallback verify handoff',
    /^prtoolsfallback[- ]/i,
    {
      provider: 'Claude',
    }
  );

  await sendMessage(page, `Delegate the PR work. ff-scenario:subagent-pr-handoff:${number}`);
  await expect(reply(conversation, `The subagent reported this exact URL: ${url}`)).toBeVisible({
    timeout: 30_000,
  });

  const prMenu = await checkEmptyPrMenu(page);

  await sendMessage(
    page,
    `Register the URL reported by the subagent. ff-scenario:workspace-pr:${number}`
  );
  await expect(reply(conversation, `Registered and verified pull request #${number}.`)).toBeVisible(
    {
      timeout: 60_000,
    }
  );
  await prMenu.click();
  const row = page.getByRole('menuitem', { name: /sandbox-fixture\/another-repository/ });
  await expect(row).toBeVisible();
  await row.hover();
  await expect(page.getByRole('menuitem', { name: 'Open on GitHub' })).toHaveAttribute('href', url);
});
