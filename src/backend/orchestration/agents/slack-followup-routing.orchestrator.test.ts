import { expect, it, vi } from 'vitest';
import type {
  SlackFollowupRoute,
  SlackThreadReplyEvent,
} from '@/backend/services/agent-definition';
import { createSlackFollowupRouting } from './slack-followup-routing.orchestrator';

const event: SlackThreadReplyEvent = {
  connectionId: 'connection',
  providerEventId: 'Ev1',
  payload: {
    version: 1,
    provider: 'SLACK',
    action: 'message',
    workspaceId: 'T1',
    appId: 'A1',
    channelId: 'C1',
    eventTs: '100.202',
    threadTs: '100.1',
    actorId: 'U2',
    actorType: 'HUMAN',
    subtype: null,
    text: 'I confirmed the regression',
    occurredAt: '1970-01-01T00:01:40.202Z',
    observedAt: '1970-01-01T00:01:40.202Z',
    sourceUrl: 'https://slack.com/archives/C1/p100202',
  },
};

const original: SlackFollowupRoute = {
  id: 'binding',
  runId: 'run',
  sessionId: 'original',
  connectionId: 'connection',
  workspaceId: 'T1',
  appId: 'A1',
  channelId: 'C1',
  threadRootTs: '100.1',
  messageTs: '100.1',
  reactionTs: '100.15',
  emoji: 'mag',
  reactorId: 'U1',
  canReply: false,
  notifyOutcome: false,
  notifyQuestion: false,
  triggerLabel: 'Investigate',
  workspaceLink: { projectId: 'project', workspaceId: 'workspace' },
  definitionRevision: 1,
  triggerRevision: 1,
  activationGeneration: 1,
  installationRevision: 0,
  noticeTs: '100.201',
  deliveryKey: '1:1:0',
};

function setup(candidates: SlackFollowupRoute[], registered = true) {
  const admit = vi.fn().mockResolvedValue({ handled: true });
  const postFollowupNotice = vi.fn().mockResolvedValue(undefined);
  const routing = createSlackFollowupRouting({
    inbox: {
      routes: vi.fn().mockResolvedValue({ registered, candidates }),
      admit,
      dueNotices: vi.fn().mockResolvedValue({ candidates, nextCursor: null }),
      noticeRoute: vi.fn().mockResolvedValue(original),
    },
    postFollowupNotice,
  });
  return { routing, admit, postFollowupNotice };
}

it('admits an ordinary reply to the only live original session while agent replies are off', async () => {
  const { routing, admit } = setup([original]);
  await expect(routing.persistThreadReply(event)).resolves.toBe(true);
  expect(admit).toHaveBeenCalledWith(
    expect.objectContaining({ event, candidates: [original], selection: original })
  );
});

it('consumes an ambiguous thread without choosing based on the commenters allowlist', async () => {
  const second = { ...original, id: 'second', sessionId: 'other', reactorIds: ['U3'] };
  const { routing, admit } = setup([original, second]);
  await expect(routing.persistThreadReply(event)).resolves.toBe(true);
  expect(admit).toHaveBeenCalledWith(
    expect.objectContaining({ selection: null, reason: 'SLACK_FOLLOWUP_AMBIGUOUS' })
  );
});

it('leaves an unrelated thread to the legacy intake path', async () => {
  const { routing, admit } = setup([], false);
  await expect(routing.persistThreadReply(event)).resolves.toBe(false);
  expect(admit).not.toHaveBeenCalled();
});

it('keeps reconciling a notice page when one candidate fails', async () => {
  const second = { ...original, id: 'second', sessionId: 'other' };
  const postFollowupNotice = vi.fn().mockResolvedValue(undefined);
  const dueNotices = vi
    .fn()
    .mockResolvedValue({ candidates: [original, second], nextCursor: 'next' });
  const routing = createSlackFollowupRouting({
    inbox: {
      routes: vi.fn(),
      admit: vi.fn(),
      dueNotices,
      noticeRoute: vi
        .fn()
        .mockRejectedValueOnce(new Error('Unavailable'))
        .mockResolvedValue(second),
    },
    postFollowupNotice,
  });
  const signal = new AbortController().signal;

  await routing.postNotices(signal);

  expect(postFollowupNotice).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ binding: expect.objectContaining({ id: second.id }) })
  );
  dueNotices.mockResolvedValue({ candidates: [], nextCursor: null });
  await routing.postNotices(signal);
  expect(dueNotices).toHaveBeenLastCalledWith(expect.any(Date), 'next');
});
