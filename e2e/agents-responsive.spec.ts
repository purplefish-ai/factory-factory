import { expect, test, type Page } from '@playwright/test';

async function assertEditorBounds(page: Page) {
  const main = page.locator('main');
  await expect(main).not.toContainText('Factory Factory');
  // Read both boxes in one layout snapshot while form autofocus scrolls the shared surface.
  const { editor, rail } = await main.evaluate((element) => ({
    editor: element.getBoundingClientRect().toJSON(),
    rail: document.querySelector('nav[aria-label="Automations"]')?.getBoundingClientRect().toJSON(),
  }));
  expect(editor).not.toBeNull();
  expect(rail).not.toBeNull();
  if (!(editor && rail)) {
    throw new Error('Missing Automations panels');
  }
  expect(editor.y).toBeGreaterThanOrEqual(rail.y + rail.height - 1);
  expect(rail.width).toBeGreaterThan(0);
  expect(rail.height).toBeGreaterThan(0);
  expect(editor.height).toBeGreaterThan(0);
  expect(editor.width).toBeGreaterThanOrEqual(400);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
  ).toBeLessThanOrEqual(1);
  const scheduleControl = main.getByRole('combobox', { name: 'Schedule', exact: true });
  if (await scheduleControl.count()) {
    const schedule = await scheduleControl.boundingBox();
    const time = await main.getByLabel('Run time (optional)').boundingBox();
    const formWidth = (await main.locator('form').boundingBox())?.width ?? 0;
    expect(schedule && time && Math.abs(schedule.y - time.y) < 1).toBe(formWidth >= 416);
  }
  for (const control of await main
    .locator('input:not([type=radio]), textarea, [role="combobox"]')
    .all()) {
    const box = await control.boundingBox();
    if (!box) {
      throw new Error('Missing form control');
    }
    expect(box.width).toBeGreaterThanOrEqual(200);
    expect(box.x).toBeGreaterThanOrEqual(editor.x);
    expect(box.x + box.width).toBeLessThanOrEqual(editor.x + editor.width + 1);
  }
}

function assertWidePanels(editor: { x: number } | null, rail: { x: number; width: number } | null) {
  if (!(editor && rail)) {
    throw new Error('Missing Automations panels');
  }
  expect(editor.x).toBeGreaterThanOrEqual(rail.x + rail.width);
}

test('wide Automations geometry requires both panels', () => {
  expect(() => assertWidePanels({ x: 100 }, null)).toThrow('Missing Automations panels');
  expect(() => assertWidePanels(null, { x: 0, width: 100 })).toThrow('Missing Automations panels');
});

for (const width of [768, 810, 1024, 1280]) {
  test(`Automations use available content width with expanded sidebar at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(
      (sidebarWidth) => localStorage.setItem('sidebar_width', String(sidebarWidth)),
      352
    );
    await page.goto('/__mobile-baseline?surface=agents');
    if (width === 1280) {
      const handle = await page
        .getByRole('button', { name: 'Resize sidebar', exact: true })
        .boundingBox();
      if (!handle) {
        throw new Error('Missing sidebar resize handle');
      }
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2 + 288, handle.y + handle.height / 2);
      await page.mouse.up();
    }

    await expect(page.getByRole('heading', { name: 'Automations', exact: true })).toBeVisible();
    await assertEditorBounds(page);
    await page.screenshot({
      path: test.info().outputPath(`detail-${width}.png`),
    });
    await page.getByRole('button', { name: 'Edit automation', exact: true }).click();
    await assertEditorBounds(page);
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Keep edit draft');
    await page.setViewportSize({ width: 1700, height: 1000 });
    const wideEditor = await page.locator('main').boundingBox();
    const wideRail = await page
      .getByRole('navigation', { name: 'Automations', exact: true })
      .boundingBox();
    assertWidePanels(wideEditor, wideRail);
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      'Keep edit draft'
    );
    await page.setViewportSize({ width, height: 1000 });
    await assertEditorBounds(page);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('button', { name: 'Create automation', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Scheduled automation', exact: true }).click();
    await assertEditorBounds(page);
    const name = page.getByRole('textbox', { name: 'Name', exact: true });
    const instructions = page.getByRole('textbox', { name: 'Instructions', exact: true });
    await name.fill('Keep creation draft');
    await instructions.fill('Review layout only');
    await page.getByLabel('Run time (optional)').fill('09:30');
    await page.setViewportSize({ width: 1700, height: 1000 });
    await page.setViewportSize({ width, height: 1000 });
    await expect(name).toHaveValue('Keep creation draft');
    await page.screenshot({
      path: test.info().outputPath(`create-${width}.png`),
    });
    await expect(instructions).toHaveValue('Review layout only');
    await expect(page.getByLabel('Run time (optional)')).toHaveValue('09:30');
    await assertEditorBounds(page);
  });
}

for (const width of [768, 810, 1024, 1280]) {
  test(`saved event drafts and replacement retain bounds on resize at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(() => localStorage.setItem('sidebar_width', '352'));
    await page.goto('/__mobile-baseline?surface=agents');
    if (width === 1280) {
      const handle = await page
        .getByRole('button', { name: 'Resize sidebar', exact: true })
        .boundingBox();
      if (!handle) {
        throw new Error('Missing sidebar resize handle');
      }
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2 + 288, handle.y + handle.height / 2);
      await page.mouse.up();
    }
    const rail = page.getByRole('navigation', { name: 'Automations', exact: true });
    await rail.locator('a[href$="event-agent?kind=event"]').click();
    await expect(
      page.getByRole('heading', { name: 'Investigate labeled issues', exact: true, level: 2 })
    ).toBeVisible();
    await expect(page.locator('main')).not.toContainText('Run history');
    await page.getByRole('button', { name: 'Edit automation', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Retain event edit');
    await page.getByText('Event settings', { exact: true }).click();
    await assertEditorBounds(page);
    await page.getByRole('button', { name: 'Validate draft', exact: true }).click();
    await expect(page.getByLabel('Draft preview')).toContainText('UNAVAILABLE');
    await page.setViewportSize({ width: 1700, height: 1000 });
    await page.setViewportSize({ width, height: 1000 });
    await expect(page.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      'Retain event edit'
    );
    await assertEditorBounds(page);
    await page.screenshot({ path: test.info().outputPath(`event-edit-${width}.png`) });
    await rail.locator('a[href$="replacement-agent?kind=event"]').click();
    await page.getByRole('button', { name: 'Edit automation', exact: true }).click();
    await page.getByRole('button', { name: 'Replace complete specification', exact: true }).click();
    const replacement = page.getByRole('textbox', {
      name: 'Full saved specification JSON',
      exact: true,
    });
    await expect(replacement).toHaveValue('');
    await replacement.fill('{"name":"Keep entire replacement draft"}');
    await page.setViewportSize({ width: 1700, height: 1000 });
    await page.setViewportSize({ width, height: 1000 });
    await expect(replacement).toHaveValue('{"name":"Keep entire replacement draft"}');
    await assertEditorBounds(page);
    await page.screenshot({ path: test.info().outputPath(`event-replacement-${width}.png`) });
  });
}

for (const width of [320, 390, 1280]) {
  test(`Automations creation menu makes kind explicit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/__mobile-baseline?surface=agents');
    await page.getByRole('button', { name: 'Create automation', exact: true }).click();
    await expect(
      page.getByRole('menuitem', { name: 'Scheduled automation', exact: true })
    ).toBeVisible();
    await page.getByRole('menuitem', { name: 'Event-triggered automation', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Create event-triggered automation', exact: true })
    ).toBeVisible();
    await expect(page.locator('main')).toContainText('paused');
    await expect(page.locator('main')).toContainText('created paused');
    const prompt = page.locator('main textarea');
    await expect(prompt).toHaveValue(/propose_automation/);
    await prompt.fill('Propose my event-triggered automation');
    await page.setViewportSize({ width: 1700, height: 900 });
    await page.setViewportSize({ width, height: 900 });
    await expect(prompt).toHaveValue('Propose my event-triggered automation');
    await expect(page.getByRole('button', { name: 'Choose launch mode' })).toHaveCount(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Review recent changes', exact: true })
    ).toBeVisible();
  });
}

test('event authoring fixture launches a real-shaped workspace and navigates to its ID', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/__mobile-baseline?surface=agents');
  await page.getByRole('button', { name: 'Create automation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Event-triggered automation', exact: true }).click();
  const launch = page.getByRole('button', { name: 'Start setup workspace', exact: true });
  await expect(launch).toBeEnabled();
  await launch.click();
  await expect(page).toHaveURL(/\/projects\/factory-factory\/workspaces\/fixture-event-workspace$/);
});
