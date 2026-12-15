import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { selectedChatTab } from './conversation';
import { launchWorkspace, openBoard, readSandbox, type Sandbox } from './sandbox';

async function trpcMutation(sandbox: Sandbox, path: string, input: unknown) {
  const response = await fetch(`${sandbox.backendUrl}/api/trpc/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ json: input }),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return z
    .object({ result: z.object({ data: z.object({ json: z.unknown() }) }) })
    .parse(await response.json()).result.data.json;
}

/** A second project, on a local clone of the seed repository, as the seed adds the first. */
async function addProject(sandbox: Sandbox, name: string) {
  const repoPath = join(sandbox.baseDir, name);
  execFileSync('git', ['clone', '--quiet', sandbox.repoPath, repoPath]);
  return z
    .object({ id: z.string(), slug: z.string(), name: z.string() })
    .parse(await trpcMutation(sandbox, 'project.create', { repoPath }));
}

test('switch back and forth between workspaces with Mod+P', async ({ page }) => {
  await openBoard(page, readSandbox());
  await launchWorkspace(page, 'Quickwren first', /Quickwren/i);
  const idle = selectedChatTab(page, /^(Idle|Stopped)\b/);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  // Completed answers link to the owning chat and reply, even when the initial
  // launch opened a bare workspace URL. The switcher should follow the sidebar.
  const firstLink = page.getByRole('link', { name: /Quickwren/i });
  await expect(firstLink).toHaveAttribute('href', /\?session=.+&message=.+/);
  const first = await firstLink.evaluate((link: HTMLAnchorElement) => link.href);
  await page.getByRole('link', { name: 'Board', exact: true }).click();
  await launchWorkspace(page, 'Quickmoth second', /Quickmoth/i);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  const secondLink = page.getByRole('link', { name: /Quickmoth/i });
  await expect(secondLink).toHaveAttribute('href', /\?session=.+&message=.+/);
  const second = await secondLink.evaluate((link: HTMLAnchorElement) => link.href);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const switcher = page.getByRole('dialog', { name: 'Switch workspace or project' });
  const options = switcher.getByRole('option');

  // The shortcut works while typing, and the previous workspace is preselected.
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeVisible();
  await expect(switcher.getByRole('combobox')).toBeFocused();
  await expect(options.first()).toContainText(/Quickwren/i);
  await expect(options.first()).toHaveAttribute('aria-selected', 'true');
  await expect(switcher).not.toContainText(/Quickmoth/i);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(first);
  await expect(switcher).toBeHidden();
  await expect(composer).toBeFocused();

  // Typing narrows the list; Enter opens the match.
  await page.keyboard.press('ControlOrMeta+p');
  await page.keyboard.type('moth');
  await expect(options).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(second);
  // Entering a workspace focuses its composer; wait for that before moving focus elsewhere.
  await expect(composer).toBeFocused();

  // In a focused terminal Ctrl+P stays with the shell. On macOS ⌘P opens the switcher, since xterm
  // leaves ⌘ chords to the browser, which would otherwise print.
  const terminal = page.locator('.xterm textarea').first();
  const mac = await page.evaluate(() => /mac/i.test(navigator.platform));
  if (mac) {
    await terminal.focus();
    await page.keyboard.press('Meta+p');
    await expect(switcher).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(switcher).toBeHidden();
  }
  await terminal.focus();
  await page.keyboard.press('Control+p');
  // Let a render that would open the dialog happen before asserting that none did.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expect(switcher).toBeHidden();
  await expect(terminal).toBeFocused();

  // A second press closes it without navigating. Outside macOS Mod is Ctrl, which the terminal
  // keeps, so start from the composer.
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeVisible();
  await page.keyboard.press('ControlOrMeta+p');
  await expect(switcher).toBeHidden();
  await expect(page).toHaveURL(second);
});

test('jump between projects with Mod+P', async ({ page }) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Quickfern home', /Quickfern/i);
  const idle = selectedChatTab(page, /^(Idle|Stopped)\b/);
  await expect(idle).toBeVisible({ timeout: 30_000 });
  // Read before leaving: the sidebar links to the chat and reply a finished workspace opens at.
  const homeLink = page.getByRole('link', { name: /Quickfern/i });
  await expect(homeLink).toHaveAttribute('href', /\?session=.+&message=.+/);
  const home = await homeLink.evaluate((link: HTMLAnchorElement) => link.href);

  const other = await addProject(sandbox, 'quickbridge');
  try {
    await page.goto(new URL(`/projects/${other.slug}/workspaces`, sandbox.frontendUrl).href);
    await launchWorkspace(page, 'Quickotter away', /Quickotter/i);
    await expect(idle).toBeVisible({ timeout: 30_000 });
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    const switcher = page.getByRole('dialog', { name: 'Switch workspace or project' });
    const options = switcher.getByRole('option');
    await expect(composer).toBeFocused();

    // The previous workspace is in the other project; ⌘P then Enter returns to it.
    await page.keyboard.press('ControlOrMeta+p');
    await expect(options.first()).toContainText(/Quickfern/i);
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(home);
    await expect(composer).toBeFocused();

    // A project's own row opens its board.
    await page.keyboard.press('ControlOrMeta+p');
    await page.keyboard.type(other.name);
    await expect(options.first()).toContainText(other.name);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(
      new URL(`/projects/${other.slug}/workspaces`, sandbox.frontendUrl).href
    );
  } finally {
    // Later specs expect the seed project alone.
    await trpcMutation(sandbox, 'project.archive', { id: other.id });
  }
});
