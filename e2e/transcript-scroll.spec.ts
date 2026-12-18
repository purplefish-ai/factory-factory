import { expect, type Locator, type Page, test } from '@playwright/test';
import { recordFirstMessageFrame } from './support/transcript-first-frame';

function gap(viewport: Locator) {
  return viewport.evaluate((element) =>
    Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop)
  );
}

// Wheel input and the virtualizer's row measurements can finish on different
// frames. Take the baseline for a resize or prepend only after both settle.
async function waitForStableGeometry(viewport: Locator) {
  await viewport.evaluate(async (element) => {
    let previous = '';
    let stableFrames = 0;
    for (let frame = 0; frame < 120; frame++) {
      await new Promise(requestAnimationFrame);
      const current = `${element.scrollTop}:${element.scrollHeight}`;
      stableFrames = current === previous ? stableFrames + 1 : 0;
      previous = current;
      if (stableFrames >= 6) {
        return;
      }
    }
    throw new Error('Reading geometry did not settle');
  });
}

test('the first populated frame follows the measured tail', async ({ page }) => {
  await recordFirstMessageFrame(page);
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect(viewport).toHaveAttribute('data-first-message-gap', /^[01]$/);
  await expect(viewport).toHaveAttribute('data-first-mounted-message', /^m-[2-3]\d$/);
});

async function expectCompletedHistory(page: Page, firstRowKey = 'm--100') {
  const viewport = page.getByTestId('transcript-viewport');
  await expect(viewport.locator(`[data-transcript-key="${firstRowKey}"]`)).toBeVisible();
  await expect(page.getByText('Loading earlier messages…')).toHaveCount(0);
  await expect(page.getByText('Beginning of conversation')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load earlier messages' })).toHaveCount(0);
}

test('typing and clearing a composer keeps the transcript at latest', async ({ page }) => {
  await page.goto('/__transcript-scroll?composer=1');
  const viewport = page.getByTestId('transcript-viewport');
  const input = page.getByRole('textbox');
  const jump = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  for (const draft of ['hello', 'A longer draft\n'.repeat(12)]) {
    await input.fill(draft);
    await expect(input).toHaveValue(draft);
    await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
    await input.fill('');
    await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
    await expect(jump).toBeHidden();
  }
});

test('new transcript starts at latest and follows viewport resizing', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Resize viewport', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('same-key tool bursts and activity changes stay attached', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.evaluate((element) => element.setAttribute('data-scroll-probe', 'running'));
  const sampledPositions = viewport.evaluate(async (element) => {
    const positions: Array<{ top: number; max: number }> = [];
    while (element.hasAttribute('data-scroll-probe')) {
      await new Promise(requestAnimationFrame);
      positions.push({
        top: element.scrollTop,
        max: Math.max(0, element.scrollHeight - element.clientHeight),
      });
    }
    return positions;
  });
  await page.getByRole('button', { name: 'Tool burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const groupToggle = viewport.locator('[data-tool-sequence="true"] button[aria-expanded]').first();
  await expect(groupToggle).toHaveAttribute('aria-expanded', 'false');
  await groupToggle.click();
  await expect(groupToggle).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const count = await viewport.locator('[data-transcript-key]').count();
  await page.getByRole('button', { name: 'Tool burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  expect(await viewport.locator('[data-tool-sequence="true"]').count()).toBe(1);
  expect(await viewport.locator('[data-transcript-key]').count()).toBeLessThanOrEqual(count + 1);
  await page.getByRole('button', { name: 'Toggle activity', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.evaluate((element) => element.removeAttribute('data-scroll-probe'));
  const positions = await sampledPositions;
  expect(positions.length).toBeGreaterThan(0);
  const backwardFrames = positions.flatMap((top, index) => {
    const previous = positions[index - 1] ?? top;
    // Replacing estimates can shrink the extent while we remain at the end.
    // Reject backward corrections beyond that legitimate geometry change.
    const shrink = Math.max(0, previous.max - top.max);
    return top.top < previous.top - shrink - 1 ? [{ index, previous, top }] : [];
  });
  expect(backwardFrames).toEqual([]);
  const previousGroupKey = await viewport
    .locator('[data-tool-sequence="true"]')
    .getAttribute('data-transcript-key');
  expect(previousGroupKey).not.toBeNull();
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Tool burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await expect(viewport.locator('[data-tool-sequence="true"]')).not.toHaveAttribute(
    'data-transcript-key',
    previousGroupKey ?? 'missing'
  );
});

test('inline task updates share the measured tail and preserve scroll intent', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const spacer = viewport.locator(':scope > div');
  const before = await spacer.evaluate((element) => element.getBoundingClientRect().height);
  await page.getByRole('button', { name: 'Toggle tasks', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Tasks', exact: true })).toBeVisible();
  await expect
    .poll(() => spacer.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(before);
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Toggle tasks', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Tasks', exact: true })).toHaveCount(0);
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -700);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await readingAnchor(viewport);
  await page.getByRole('button', { name: 'Toggle tasks', exact: true }).click();
  await viewport.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  await expectAnchor(viewport, anchor);
  await page.getByRole('button', { name: 'Scroll to bottom', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Tasks', exact: true })).toBeVisible();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('upward input yields immediately and the jump overlay does not resize the viewport', async ({
  page,
}) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const height = await viewport.evaluate((element) => element.clientHeight);
  await viewport.hover();
  await page.mouse.wheel(0, -500);
  const jump = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  await expect(jump).toBeVisible();
  expect(await viewport.evaluate((element) => element.clientHeight)).toBe(height);
  const top = await viewport.evaluate((element) => element.scrollTop);
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await viewport.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  );
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(top);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('pane return resumes following and preserves a reading position', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Hide or show', exact: true }).click();
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await page.getByRole('button', { name: 'Hide or show', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -500);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await readingAnchor(viewport);
  await page.getByRole('button', { name: 'Hide or show', exact: true }).click();
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await page.getByRole('button', { name: 'Hide or show', exact: true }).click();
  // Re-enabling the engine may re-estimate its prefix; preserve visible content.
  await expectAnchor(viewport, anchor);
});

test('reading anchor survives prepend and session switching', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -800);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await readingAnchor(viewport);
  await page.getByRole('button', { name: 'Prepend history', exact: true }).click();
  await expectAnchor(viewport, anchor);
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await expectAnchor(viewport, anchor);
});

test('reading inside a row gap survives prepend and a session round trip', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -800);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await viewport.evaluate((element) => {
    const viewportTop = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>('[data-transcript-key]')].find(
      (item) => item.getBoundingClientRect().top > viewportTop + 20
    );
    if (!row?.dataset.transcriptKey) {
      throw new Error('Missing row after the reading position');
    }
    // Model a user adjustment into the gap, rather than an automatic layout write.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: 1 }));
    element.scrollTop += row.getBoundingClientRect().top - viewportTop - 4;
    element.dispatchEvent(new Event('scroll'));
    return { key: row.dataset.transcriptKey, top: viewportTop + 4 };
  });
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('workspace-panel-scroll-fixture-W1')))
    .toContain('"offset":-4');
  await page.getByRole('button', { name: 'Prepend history', exact: true }).click();
  await expectAnchor(viewport, anchor);
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await expectAnchor(viewport, anchor);
});

test('engine start anchoring never implicitly follows same-key growth', async ({ page }) => {
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await page.getByRole('button', { name: 'End command', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Cancel command', exact: true }).click();
  const top = await viewport.evaluate((element) => element.scrollTop);
  await page.getByRole('button', { name: 'Grow engine row', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeGreaterThanOrEqual(199);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(top);
});

test('engine native end anchoring follows append and same-key growth', async ({ page }) => {
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await page.getByRole('button', { name: 'Toggle native follow', exact: true }).click();
  await page.getByRole('button', { name: 'End command', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Append engine row', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Grow engine row', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('transcript follows a burst of output', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('engine compensates a late above-viewport resize after backward input and cancellation', async ({
  page,
}) => {
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await page.getByRole('button', { name: 'End command', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Cancel command', exact: true }).click();
  await viewport.hover();
  await page.mouse.wheel(0, -1000);
  await expect.poll(() => gap(viewport)).toBeGreaterThan(500);
  const anchor = await viewport.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>('[data-row-key]')].find(
      (item) => item.getBoundingClientRect().bottom > top
    );
    return { key: row?.dataset.rowKey, top: row?.getBoundingClientRect().top };
  });
  expect(anchor.key).toBeDefined();
  const spacer = viewport.locator(':scope > div');
  const extent = await spacer.evaluate((element) => element.getBoundingClientRect().height);
  await page.getByRole('button', { name: 'Grow preceding engine row', exact: true }).click();
  await expect
    .poll(() => spacer.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(extent + 200);
  await expect
    .poll(async () => (await viewport.locator(`[data-row-key="${anchor.key}"]`).boundingBox())?.y)
    .toBe(anchor.top);
  await expect.poll(() => gap(viewport)).toBeGreaterThan(500);
});

test('engine measures a newly mounted row taller than the viewport without shifting its top', async ({
  page,
}) => {
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await page.getByRole('button', { name: 'Prepend giant engine row', exact: true }).click();
  const row = viewport.locator('[data-row-key="999"]');
  await expect.poll(async () => (await row.boundingBox())?.height).toBe(1200);
  await expect
    .poll(() =>
      viewport.locator(':scope > div').evaluate((element) => element.getBoundingClientRect().height)
    )
    .toBe(4400);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await page.getByRole('button', { name: 'Prepend giant engine row', exact: true }).click();
  await expect(viewport.locator('[data-row-key="1000"]')).toHaveAttribute(
    'data-engine-measured-height',
    '1200'
  );
  const keys = await viewport
    .locator('[data-row-key]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-row-key')));
  expect(new Set(keys).size).toBe(keys.length);
});

test('pinned engine clamp retries omit behavior and remain compensation', async ({ page }) => {
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await page.getByRole('button', { name: 'End command', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Cancel command', exact: true }).click();
  await viewport.evaluate((element) => {
    element.scrollTop -= 30;
    element.dispatchEvent(new Event('scroll'));
  });
  const before = Number(await viewport.getAttribute('data-deferred-writes'));
  await page.getByRole('button', { name: 'Grow preceding engine row', exact: true }).click();
  await expect
    .poll(async () => Number(await viewport.getAttribute('data-deferred-writes')))
    .toBeGreaterThan(before);
  await expect(viewport).toHaveAttribute('data-deferred-allowed', 'true');
  await expect.poll(() => gap(viewport)).toBe(30);
});

test('pinned engine touch-held compensation flush omits behavior', async ({ page }) => {
  // Exercise the installed engine's iOS branch; this does not emulate device physics.
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'userAgent', {
      get: () => 'iPhone Safari engine characterization',
    })
  );
  await page.goto('/__transcript-scroll?engine=1');
  const viewport = page.getByTestId('engine-viewport');
  await viewport.evaluate((element) => {
    element.scrollTop = 1600;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect(viewport.locator('[data-row-key="19"]')).toBeAttached();
  const before = Number(await viewport.getAttribute('data-deferred-writes'));
  await viewport.dispatchEvent('touchstart');
  await page.getByRole('button', { name: 'Grow preceding engine row', exact: true }).click();
  await expect(viewport.locator('[data-row-key="19"]')).toHaveAttribute(
    'data-engine-measured-height',
    '280'
  );
  expect(Number(await viewport.getAttribute('data-deferred-writes'))).toBe(before);
  await viewport.dispatchEvent('touchend');
  await expect
    .poll(async () => Number(await viewport.getAttribute('data-deferred-writes')))
    .toBeGreaterThan(before);
  await expect(viewport).toHaveAttribute('data-deferred-allowed', 'true');
});

test('held touch keeps new output inhibited despite a queued scrollend', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const top = await viewport.evaluate((element) => element.scrollTop);
  await viewport.dispatchEvent('touchstart');
  await viewport.dispatchEvent('scrollend');
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeGreaterThan(100);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(top);
  await viewport.dispatchEvent('touchend');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
});

test('hydration suspends positioning and keeps the committed reading anchor', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -600);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await readingAnchor(viewport);
  await page.getByRole('button', { name: 'Toggle hydration', exact: true }).click();
  await expect(viewport).toContainText('Loading session…');
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await recordFirstMessageFrame(page, true);
  await page.getByRole('button', { name: 'Toggle hydration', exact: true }).click();
  await expect(viewport).toHaveAttribute('data-first-message-frame', anchor.key);
  await expectAnchor(viewport, anchor);
});

test('reading clamped to the bottom by rewind does not resume following', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -600);
  const jump = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  await expect(jump).toBeVisible();
  await page.getByRole('button', { name: 'Rewind', exact: true }).click();
  // The saved anchor moves into the rewound window only after restoration commits.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('workspace-panel-scroll-fixture-W1')))
    .toMatch(/"key":"(?:m-[01]|transcript:header)"/);
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();
  const top = await viewport.evaluate((element) => element.scrollTop);
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeGreaterThan(100);
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(top);
  await expect(jump).toBeVisible();
});

test('header image sizing and text wrapping preserve follow or keyed reading intent', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() =>
    window.addEventListener('error', (event) => {
      document.documentElement?.setAttribute('data-scroll-window-error', event.message);
    })
  );
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const spacer = viewport.locator(':scope > div');
  const extent = await spacer.evaluate((element) => element.getBoundingClientRect().height);
  await page.getByRole('button', { name: 'Resize image header', exact: true }).click();
  await expect
    .poll(() => spacer.evaluate((element) => element.getBoundingClientRect().height))
    // Following may also mount and measure previously estimated message rows.
    .toBeGreaterThanOrEqual(extent + 216);
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -700);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  await waitForStableGeometry(viewport);
  const anchor = await readingAnchor(viewport);
  const readingExtent = await spacer.evaluate((element) => element.getBoundingClientRect().height);
  await page.getByRole('button', { name: 'Resize image header', exact: true }).click();
  await expect
    .poll(() => spacer.evaluate((element) => element.getBoundingClientRect().height))
    .toBe(readingExtent - 216);
  await expectAnchor(viewport, anchor);
  await page.getByRole('button', { name: 'Resize width', exact: true }).click();
  await expectAnchor(viewport, anchor);
  expect(errors).toEqual([]);
  await expect(page.locator('html')).not.toHaveAttribute('data-scroll-window-error');
});

test('workspace round trip and reload restore real persisted keyed positions', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -700);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  const anchor = await readingAnchor(viewport);
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('workspace-panel-scroll-fixture-W1')))
    .toContain('"intent":"reading"');
  await page.getByRole('button', { name: 'Switch workspace', exact: true }).click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Switch workspace', exact: true }).click();
  await expectAnchor(viewport, anchor);
  await recordFirstMessageFrame(page);
  await page.reload();
  await expect(viewport).toHaveAttribute('data-first-message-frame', anchor.key);
  await expectAnchor(viewport, anchor);
});

function readingAnchor(viewport: Locator) {
  return viewport.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const row = [...element.querySelectorAll<HTMLElement>('[data-transcript-key]')].find(
      (item) => item.getBoundingClientRect().bottom > top
    );
    if (!row?.dataset.transcriptKey) {
      throw new Error('Missing visible keyed row');
    }
    return { key: row.dataset.transcriptKey, top: row.getBoundingClientRect().top };
  });
}
function expectAnchor(viewport: Locator, anchor: { key: string; top: number }) {
  return expect
    .poll(
      async () => (await viewport.locator(`[data-transcript-key="${anchor.key}"]`).boundingBox())?.y
    )
    .toBe(anchor.top);
}

test('thinking wrapping and completion do not move the conversation', async ({ page }) => {
  await page.goto('/__transcript-scroll?footer=1');
  const viewport = page.getByTestId('transcript-viewport');
  const footer = page.getByTestId('thinking-footer');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  const geometry = () =>
    viewport.evaluate((element) => ({
      top: element.scrollTop,
      height: element.clientHeight,
      extent: element.scrollHeight,
    }));
  const initial = await geometry();
  for (const name of ['Toggle activity', 'Change thinking', 'Toggle activity', 'Toggle activity']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect.poll(geometry).toEqual(initial);
    await expect(footer).toHaveCSS('height', '32px');
  }
  expect(await viewport.locator('[aria-label="Session activity"]').count()).toBe(0);
  await page.getByRole('button', { name: 'Show thinking preview' }).click();
  await expect(page.getByRole('dialog', { name: 'Thinking preview' })).toBeVisible();
  await expect.poll(geometry).toEqual(initial);
  await page.keyboard.press('Escape');
  await viewport.hover();
  await page.mouse.wheel(0, -500);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  await waitForStableGeometry(viewport);
  const reading = await geometry();
  await page.getByRole('button', { name: 'Change thinking', exact: true }).click();
  await expect.poll(geometry).toEqual(reading);
  await page.getByRole('button', { name: 'Toggle activity', exact: true }).click();
  await expect.poll(geometry).toEqual(reading);
});

test('completed thinking cannot leave focus inside a hidden preview', async ({ page }) => {
  await page.goto('/__transcript-scroll?footer=1');
  const footer = page.getByTestId('thinking-footer');
  const toggle = page.getByRole('button', { name: 'Toggle activity', exact: true });
  await toggle.click();
  const trigger = page.getByRole('button', { name: 'Show thinking preview' });
  await trigger.focus();
  await expect(trigger).toBeFocused();
  // Complete work without moving focus to the fixture control first.
  await toggle.evaluate((button) => button.click());
  await expect
    .poll(() => footer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(false);
  await expect(footer.locator(':scope > div')).toHaveAttribute('inert');
  const inactiveTrigger = footer.getByRole('button', { name: 'Show thinking preview' });
  await expect(inactiveTrigger).toBeDisabled();
  await inactiveTrigger.evaluate((button) => button.focus());
  await expect(inactiveTrigger).not.toBeFocused();
  await toggle.click();
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Thinking preview' })).toBeVisible();
  await toggle.evaluate((button) => button.click());
  await expect(page.getByRole('dialog', { name: 'Thinking preview' })).toHaveCount(0);
  await expect
    .poll(() => footer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(false);
});

test('thinking completion preserves focus outside the preview', async ({ page }) => {
  await page.goto('/__transcript-scroll?footer=1');
  const toggle = page.getByRole('button', { name: 'Toggle activity', exact: true });
  await toggle.click();
  const outside = page.getByRole('button', { name: 'Change thinking', exact: true });
  await outside.focus();
  await toggle.evaluate((button) => button.click());
  await expect(outside).toBeFocused();
});

test('older history loads near the top, preserves content at the top, and keeps rows virtualized', async ({
  page,
}) => {
  await page.goto('/__transcript-scroll?history=1');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await expect(page.getByText('History requests: 0')).toBeVisible();
  await viewport.hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expect(page.getByText('Loading earlier messages…')).toBeVisible();
  await expect(page.getByText('Loading earlier messages…')).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('History requests: 1')).toBeVisible();
  const original = viewport.locator('[data-transcript-key="m-0"]');
  const relativeTop = () =>
    original.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        (element.closest('[data-testid="transcript-viewport"]')?.getBoundingClientRect().top ?? 0)
    );
  const before = await relativeTop();
  await page.getByRole('button', { name: 'Resolve history page', exact: true }).click();
  await expect.poll(relativeTop).toBe(before);
  expect(await viewport.locator('[data-transcript-key]').count()).toBeLessThan(25);
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expectCompletedHistory(page);
  await expect(page.getByText('History requests: 1')).toBeVisible();
});

test('failed older history stays visible until an explicit retry', async ({ page }) => {
  await page.goto('/__transcript-scroll?history=1');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeVisible();
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expect(page.getByText('Loading earlier messages…')).toBeVisible();
  await page.getByRole('button', { name: 'Fail history page', exact: true }).click();
  await expect(page.getByText('History temporarily unavailable')).toBeVisible();
  await expect(page.getByText('History requests: 1')).toBeVisible();
  await expect(viewport.locator('[data-transcript-key="m-0"]')).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('History requests: 2')).toBeVisible();
  await page.getByRole('button', { name: 'Resolve history page', exact: true }).click();
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expectCompletedHistory(page);
});

test('paging adjacent tools preserves the expanded existing group and its anchor', async ({
  page,
}) => {
  await page.goto('/__transcript-scroll?history-tools=1');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByText('Loading earlier messages…')).toBeVisible();
  const group = viewport.locator('[data-transcript-key="tool-seq-tool-100"]');
  const toggle = group.locator('button[aria-expanded]').first();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await waitForStableGeometry(viewport);
  const relativeTop = () =>
    group.evaluate(
      (element) =>
        element.getBoundingClientRect().top -
        (element.closest('[data-testid="transcript-viewport"]')?.getBoundingClientRect().top ?? 0)
    );
  const before = await relativeTop();
  await page.getByRole('button', { name: 'Resolve tools page', exact: true }).click();
  await expect.poll(relativeTop).toBe(before);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: 'Publish live snapshot', exact: true }).click();
  await expect.poll(relativeTop).toBe(before);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(
    group.getByRole('button', { name: 'Reading file-100.ts Running', exact: true })
  ).toBeVisible();
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expectCompletedHistory(page, 'tool-seq-tool-0');
  await expect
    .poll(() =>
      viewport
        .locator('[data-transcript-key="tool-seq-tool-0"]')
        .evaluate(
          (element) =>
            element.getBoundingClientRect().top -
            (element.closest('[data-testid="transcript-viewport"]')?.getBoundingClientRect().top ??
              0)
        )
    )
    .toBe(16);
});

test('history fixture keeps paging state separate across sessions', async ({ page }) => {
  await page.goto('/__transcript-scroll?history=1');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByText('Loading earlier messages…')).toBeVisible();
  await page.getByRole('button', { name: 'Resolve history page', exact: true }).click();
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await expect(page.getByText('Session B', { exact: true })).toBeVisible();
  await expect(page.getByText('History requests: 0')).toBeVisible();
  await viewport.hover();
  await page.mouse.wheel(0, -100_000);
  await expect(page.getByText('Loading earlier messages…')).toBeVisible();
  await expect(page.getByText('History requests: 1')).toBeVisible();
  await page.getByRole('button', { name: 'Switch session', exact: true }).click();
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  await expectCompletedHistory(page);
});

test('history loading feedback stays fully visible at the top', async ({ page }) => {
  await page.goto('/__transcript-scroll?history-tools=1');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await viewport.evaluate((element) => {
    // Pair the synthetic movement with user input, as a wheel/scrollbar would.
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
    element.scrollTop = 0;
  });
  const loading = page.getByText('Loading earlier messages…');
  await expect(loading).toBeVisible();
  await viewport.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++) {
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(loading).toBeInViewport({ ratio: 1 });
});

test('overlapping message and tool bursts keep following without user input', async ({ page }) => {
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await page.evaluate(async () => {
    const click = (name: string) => {
      const button = [...document.querySelectorAll('button')].find(
        (item) => item.textContent === name
      );
      if (!button) {
        throw new Error(`Missing ${name}`);
      }
      button.click();
    };
    for (let i = 0; i < 30; i++) {
      click('Tool burst');
      click('Toggle activity');
      await new Promise(requestAnimationFrame);
      click('Append burst');
      await new Promise(requestAnimationFrame);
      click('Trim window');
      await new Promise(requestAnimationFrame);
      const saved = localStorage.getItem('workspace-panel-scroll-fixture-W1');
      if (saved?.includes('"intent":"reading"')) {
        throw new Error(`Lost following during burst ${i}`);
      }
    }
  });
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await expect(page.getByRole('button', { name: 'Scroll to bottom', exact: true })).toBeHidden();
});

test('desktop to mobile resizing during output preserves following and reading intent', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/__transcript-scroll');
  const viewport = page.getByTestId('transcript-viewport');
  const jump = page.getByRole('button', { name: 'Scroll to bottom', exact: true });
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  for (const size of [
    { width: 375, height: 667 },
    { width: 667, height: 375 },
    { width: 375, height: 420 },
    { width: 1100, height: 800 },
  ]) {
    await page.getByRole('button', { name: 'Append burst', exact: true }).click();
    await page.setViewportSize(size);
    await page.getByRole('button', { name: 'Tool burst', exact: true }).click();
    await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
    await expect(jump).toBeHidden();
  }
  await viewport.hover();
  await page.mouse.wheel(0, -700);
  await expect(jump).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await page.getByRole('button', { name: 'Append burst', exact: true }).click();
  await expect(jump).toBeVisible();
  await expect.poll(() => gap(viewport)).toBeGreaterThan(100);
  await jump.click();
  await expect.poll(() => gap(viewport)).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();
});

for (const count of [3000, 12_000]) {
  test(`archived transcript bounds mounted rows at ${count} messages`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({
      width: testInfo.project.name === 'desktop' ? 1100 : 375,
      height: 900,
    });
    await page.goto(`/__transcript-scroll?archive=${count}`);
    const viewport = page.getByRole('region', { name: 'Archived conversation' });
    const rows = viewport.locator('[data-transcript-key]');
    await expect(
      viewport.getByText(`Read ${count / 3 - 1}. Next.`, { exact: true })
    ).toBeInViewport();
    const openMs = await page.evaluate(
      () => performance.measure('latest-visible', 'archive-open').duration
    );
    await waitForStableGeometry(viewport);
    expect(await gap(viewport)).toBeLessThanOrEqual(1);
    const endRows = await rows.count();
    expect(endRows).toBeLessThanOrEqual(60);
    await viewport.focus();
    await expect(viewport).toBeFocused();
    const disclosure = viewport
      .locator(`[data-index="${(count / 3) * 2 - 2}"] button[aria-expanded]`)
      .first();
    await disclosure.click();
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    await viewport.evaluate((el) => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -1 }));
      el.scrollTop = el.scrollHeight / 2;
    });
    await waitForStableGeometry(viewport);
    const middleRows = await rows.count();
    expect(middleRows).toBeLessThanOrEqual(60);
    await testInfo.attach('archive-render', {
      contentType: 'application/json',
      body: JSON.stringify({ endRows, middleRows, openMs }),
    });
    expect(await gap(viewport)).toBeGreaterThan(900);
    await viewport.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(viewport.getByText('Read 0. Next.', { exact: true })).toBeInViewport();
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  });
}
test('archive allows whole-document find and copy', async ({ page }) => {
  await page.goto('/__transcript-scroll?archive=120');
  await page.getByRole('button', { name: 'Show all for Find and copy' }).click();
  await expect(page.getByText('Read 0. Next.', { exact: true })).toBeAttached();
  await expect(page.getByText('Read 39. Next.', { exact: true })).toBeAttached();
  await page.getByRole('button', { name: 'Return to latest' }).click();
  await expect(page.getByText('Read 39. Next.', { exact: true })).toBeInViewport();
});
