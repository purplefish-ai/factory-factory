import { expect, test } from '@playwright/test';
import {
  armCrashPoint,
  backendStatus,
  ensureBackendRunning,
  isCrashPointArmed,
  hydrationsSince,
  killBackend,
  readServerOutput,
  restartBackend,
  waitForBackendExit,
} from '../support/backend-process';
import { expectChatReloaded, expectNoReload, markPage, trackSockets } from '../support/no-reload';
import { selectedChatTab, sendMessage } from './conversation';
import { expectHolds } from './restart-support';
import {
  launchWorkspace,
  openBoard,
  readSandbox,
  reply,
  rolloutHolding,
  turnStarts,
} from './sandbox';

// Crash points end the server where server code declares them (src/backend/services/
// crash-point.ts), as a crash there would. One that no code declares cannot be armed.

test.afterEach(async () => {
  await ensureBackendRunning();
});

test('arming a crash point that no code declares fails', async () => {
  expect(() => armCrashPoint('no-such-crash-point')).toThrow(
    /No code declares crash point "no-such-crash-point"; declared: .*after-message-queued/
  );
  expect(isCrashPointArmed('no-such-crash-point')).toBe(false);
  expect(await backendStatus()).toMatchObject({ state: 'running' });
});

test('counts two identical inputs across a fake provider restart', async ({ page }) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  const sockets = trackSockets(page);
  const prompt = 'Crashfinch repeats this message';
  const conversation = await launchWorkspace(page, prompt, /crashfinch/);
  await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible({ timeout: 60_000 });
  const rollout = rolloutHolding(sandbox, 'Crashfinch');
  const before = turnStarts(rollout.file);
  expect(before).toHaveLength(1);
  const chatsBefore = sockets.opened('/chat');
  await killBackend('SIGKILL');
  await restartBackend();
  await expectChatReloaded(sockets, chatsBefore);
  expect(turnStarts(rollout.file)).toEqual(before);

  await sendMessage(page, prompt);
  await expect(reply(conversation, prompt)).toHaveCount(2, { timeout: 60_000 });
  expect(turnStarts(rollout.file)).toHaveLength(2);
  expect(new Set(turnStarts(rollout.file)).size).toBe(2);
});

test('an armed crash point ends the server once, where it is declared', async ({ page }) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  const prompt = 'Crashlark queues a message';
  const sockets = trackSockets(page);
  const conversation = await launchWorkspace(page, prompt, /crashlark/);
  const rollout = rolloutHolding(sandbox, 'Crashlark');
  const marker = await markPage(page);
  const chatsBefore = sockets.opened('/chat');

  armCrashPoint('after-message-queued');
  const message = 'Crashlark message accepted before the crash';
  await sendMessage(page, message);
  expect(await waitForBackendExit()).toEqual({ code: null, signal: 'SIGKILL' });
  expect(readServerOutput()).toContain('crash point after-message-queued reached');
  expect(isCrashPointArmed('after-message-queued')).toBe(false);
  await expect(page.getByTestId('connection-banner-reconnecting')).toBeVisible({
    timeout: 10_000,
  });

  // Restarted unarmed: the server stays up and the page recovers.
  await restartBackend();
  await expect(page.getByTestId('connection-banner-reconnecting')).toHaveCount(0, {
    timeout: 60_000,
  });
  await expectChatReloaded(sockets, chatsBefore);
  await expect(reply(conversation, message)).toBeVisible({ timeout: 60_000 });
  const afterRestart = 'Crashlark responds over the replacement connection';
  const beforeFollowUp = turnStarts(rollout.file).length;
  expect(beforeFollowUp).toBe(2);
  await sendMessage(page, afterRestart);
  await expect(reply(conversation, afterRestart)).toBeVisible({ timeout: 60_000 });
  expect(turnStarts(rollout.file)).toHaveLength(beforeFollowUp + 1);
  await expect(reply(conversation, prompt)).toHaveCount(1, { timeout: 60_000 });
  expect(await backendStatus()).toMatchObject({ state: 'running' });
  await expectNoReload(page, marker);
});

test('a message accepted before a crash is delivered after the restart', async ({ page }) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  const sockets = trackSockets(page);
  const conversation = await launchWorkspace(page, 'Crashwren keeps its queue', /crashwren/);
  const rollout = rolloutHolding(sandbox, 'Crashwren');
  const marker = await markPage(page);
  const chatsBefore = sockets.opened('/chat');

  armCrashPoint('after-message-queued');
  const message = 'Crashwren message accepted before the crash';
  await sendMessage(page, message);
  expect(await waitForBackendExit()).toEqual({ code: null, signal: 'SIGKILL' });
  // The page shows it queued, with a button to cancel it.
  await expect(conversation.getByRole('button', { name: 'Cancel queued message' })).toBeVisible();
  await expect(conversation.getByText(message, { exact: true })).toBeVisible();

  const crashedAt = new Date().toISOString();
  await restartBackend();
  await expect(page.getByTestId('connection-banner-reconnecting')).toHaveCount(0, {
    timeout: 60_000,
  });
  // The restarted server has loaded this session, and the page has it over a new chat socket.
  await expect
    .poll(() => hydrationsSince(rollout.threadId, crashedAt).length, { timeout: 60_000 })
    .toBe(1);
  await expectChatReloaded(sockets, chatsBefore);
  await expect(reply(conversation, 'Crashwren keeps its queue')).toBeVisible();
  await expectNoReload(page, marker);

  // Known bug: an accepted prompt is lost when the server crashes before dispatch; plan task 3.4
  // (durable prompts, docs/superpowers/plans/2026-11-27-architecture-consolidation.md) makes this
  // pass, and this marker is then removed. Everything above must pass; only the line below fails.
  // Its short wait is enough today; a durable queue may need longer to dispatch the message.
  test.fail();
  await expect(reply(conversation, message)).toBeVisible({ timeout: 5000 });
});

test('advances a queued prompt with no browser after SIGKILL', async ({ page, context }) => {
  const sandbox = readSandbox();
  await openBoard(page, sandbox);
  await launchWorkspace(page, 'Crashswift starts a conversation', /crashswift/);
  const url = page.url();
  const rollout = rolloutHolding(sandbox, 'Crashswift');
  const before = turnStarts(rollout.file).length;
  expect(before).toBe(1);

  armCrashPoint('after-message-queued');
  const message = 'Crashswift continues with nobody watching';
  await sendMessage(page, message);
  expect(await waitForBackendExit()).toEqual({ code: null, signal: 'SIGKILL' });
  expect(isCrashPointArmed('after-message-queued')).toBe(false);
  expect(turnStarts(rollout.file)).toHaveLength(before);
  await page.close();
  expect(context.pages()).toHaveLength(0);

  await restartBackend();
  await expect.poll(() => turnStarts(rollout.file).length, { timeout: 60_000 }).toBe(before + 1);
  const delivered = turnStarts(rollout.file);
  expect(delivered).toHaveLength(before + 1);
  const viewer = await context.newPage();
  const sockets = trackSockets(viewer);
  await viewer.goto(url);
  const conversation = viewer.getByRole('log', { name: 'Conversation' });
  await expect(reply(conversation, message)).toHaveCount(1, { timeout: 60_000 });
  await expect(selectedChatTab(viewer, /^(Idle|Stopped)\b/)).toBeVisible({ timeout: 60_000 });

  // Force another startup reconciliation, then inspect the reconnected chat.
  const chatsBefore = sockets.opened('/chat');
  await killBackend('SIGKILL');
  await restartBackend();
  await expectChatReloaded(sockets, chatsBefore);
  await expectHolds(1000, async () => {
    await expect(reply(conversation, message)).toHaveCount(1);
    expect(turnStarts(rollout.file)).toEqual(delivered);
  });
});

for (const { point, word, sends } of [
  { point: 'after-human-attempt-armed', word: 'Crashkite', sends: 0 },
  { point: 'before-human-attempt-settlement', word: 'Crashowl', sends: 1 },
]) {
  test(`does not replay an ambiguous prompt at ${point}`, async ({ page }) => {
    const sandbox = readSandbox();
    await openBoard(page, sandbox);
    const sockets = trackSockets(page);
    await launchWorkspace(page, `${word} starts a conversation`, new RegExp(word, 'i'));
    await expect(selectedChatTab(page, /^Idle\b/)).toBeVisible({ timeout: 60_000 });
    const rollout = rolloutHolding(sandbox, word);
    const before = turnStarts(rollout.file).length;
    expect(before).toBe(1);
    const chatsBefore = sockets.opened('/chat');

    armCrashPoint(point);
    const prompt = `${word} may have acted`;
    await sendMessage(page, prompt);
    expect(await waitForBackendExit()).toEqual({ code: null, signal: 'SIGKILL' });
    expect(readServerOutput()).toContain(`crash point ${point} reached`);
    expect(isCrashPointArmed(point)).toBe(false);
    const starts = turnStarts(rollout.file);
    expect(starts).toHaveLength(before + sends);

    await restartBackend();
    await expectChatReloaded(sockets, chatsBefore);
    const review = page.getByRole('region', { name: 'Message delivery' });
    await expect(review.getByText('Delivery unknown')).toBeVisible({ timeout: 60_000 });
    await expect(review.getByText(prompt, { exact: true })).toBeVisible();
    await expectHolds(1000, () => {
      expect(turnStarts(rollout.file)).toEqual(starts);
    });
    await review.getByRole('button', { name: 'Continue without resending' }).click();
    await expect(review).toHaveCount(0, { timeout: 60_000 });
    expect(turnStarts(rollout.file)).toEqual(starts);
  });
}
