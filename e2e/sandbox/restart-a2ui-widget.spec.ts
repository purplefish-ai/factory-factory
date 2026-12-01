import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { parseChatServerMessage } from '../../src/shared/acp-protocol/protocol/chat-server-message-schema';
import { SessionReplayAssembler } from '../../src/shared/acp-protocol/protocol/replay-framing';
import { ChatMessageSchema } from '../../src/shared/websocket/chat-message.schema';
import { ensureBackendRunning, killBackend, restartBackend } from '../support/backend-process';
import { expectNoReload, markPage } from '../support/no-reload';
import { selectedChatTab, sendMessage } from './conversation';
import { launchWorkspace, openBoard, readSandbox, reply } from './sandbox';

const screenshotDirectory = resolve(import.meta.dirname, '../../.context/verify');
const introduction = 'I ran the chat suite.';
const conclusion = 'Two failures need attention.';

function transcriptPosition(locator: Locator) {
  return locator.evaluate((element) => {
    const row = element.closest('[data-transcript-key]');
    const id = row?.getAttribute('data-transcript-key');
    if (!(row && id)) {
      throw new Error('Expected a virtual transcript row with a key');
    }
    return {
      id,
      index: Number(row.getAttribute('data-index')),
    };
  });
}

function decodeFrame(payload: string | Buffer): unknown {
  try {
    const value: unknown = JSON.parse(payload.toString());
    return value;
  } catch {
    return undefined;
  }
}

// The first frame on a reconnect can be unrelated to the transcript. Match the complete
// replay to the load request on that very socket and verify it includes the durable widget.
function trackWidgetReplays(page: Page) {
  const chats: { closed: boolean; replayedWidgetIds: string[] }[] = [];
  page.on('websocket', (socket) => {
    if (new URL(socket.url()).pathname !== '/chat') {
      return;
    }
    const chat: (typeof chats)[number] = { closed: false, replayedWidgetIds: [] };
    const assembler = new SessionReplayAssembler();
    let loadRequestId: string | undefined;
    chats.push(chat);

    socket.on('framesent', ({ payload }) => {
      const request = ChatMessageSchema.safeParse(decodeFrame(payload));
      if (request.success && request.data.type === 'load_session' && request.data.loadRequestId) {
        if (loadRequestId !== request.data.loadRequestId) {
          assembler.reset();
          chat.replayedWidgetIds = [];
        }
        loadRequestId = request.data.loadRequestId;
      }
    });
    socket.on('framereceived', ({ payload }) => {
      if (!loadRequestId) {
        return;
      }
      const replay = parseChatServerMessage(assembler.accept(decodeFrame(payload)));
      if (
        replay.success &&
        replay.message.type === 'session_replay_batch' &&
        replay.message.loadRequestId === loadRequestId
      ) {
        chat.replayedWidgetIds = (replay.message.replayEvents ?? []).flatMap((event) =>
          event.type === 'agent_message' && event.data.type === 'widget_surface' && event.messageId
            ? [event.messageId]
            : []
        );
        loadRequestId = undefined;
      }
    });
    socket.on('close', () => {
      chat.closed = true;
      assembler.reset();
    });
  });
  return {
    opened: () => chats.length,
    waitForWidget: async (before: number, widgetRowId: string) => {
      await expect
        .poll(
          () =>
            chats
              .slice(before)
              .some(
                (chat) =>
                  !chat.closed &&
                  chat.replayedWidgetIds.filter((messageId) => messageId === widgetRowId).length ===
                    1
              ),
          {
            timeout: 60_000,
            message: 'the new chat socket replayed the durable widget exactly once',
          }
        )
        .toBe(true);
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEnabled({
        timeout: 60_000,
      });
    },
  };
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
    const prefix = `widgetreplay${provider.toLowerCase()}`;
    const workspace = `${prefix} chat test report`;
    const conversation = await launchWorkspace(page, workspace, new RegExp(`^${prefix}[- ]`, 'i'), {
      provider,
    });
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

    const replays = trackWidgetReplays(page);
    const mark = await markPage(page);
    expect(await killBackend('SIGKILL')).toMatchObject({ lastExit: { signal: 'SIGKILL' } });
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeDisabled({
      timeout: 60_000,
    });
    await restartBackend();
    await replays.waitForWidget(0, widgetRowId);
    // The selected tab was Idle before the crash. Waiting for Stopped proves the page
    // has consumed the restarted backend's runtime state before we read its transcript.
    await expect(selectedChatTab(page, /^Stopped\b/)).toBeVisible({ timeout: 60_000 });
    expect(await assertWidget()).toBe(widgetRowId);
    await expectNoReload(page, mark);

    const opened = replays.opened();
    await page.reload();
    await replays.waitForWidget(opened, widgetRowId);
    expect(await assertWidget()).toBe(widgetRowId);
  });
}
