import { describe, expect, it } from 'vitest';
import { classifySlackEnvelope } from './slack-event-message';

const listener = { connectionId: 'slack', workspaceId: 'T1', appId: 'A1' };
const observedAt = new Date('2023-11-14T22:13:30.000Z');
const reaction = {
  type: 'reaction_added',
  user: 'U-reactor',
  item_user: 'U-author',
  reaction: 'mag',
  event_ts: '1700000009.123456',
  item: { type: 'message', channel: 'C1', ts: '1700000000.000100' },
};

function classify(event: unknown, appId = 'A1', workspaceId = 'T1') {
  return classifySlackEnvelope(
    listener,
    {
      type: 'events_api',
      body: {
        api_app_id: appId,
        team_id: workspaceId,
        event_id: 'Ev-react',
        type: 'event_callback',
        event,
      },
    },
    observedAt
  );
}

describe('Slack reaction events', () => {
  it('stores a reference with exact provider timestamps and the reactor', () => {
    expect(
      classify({ ...reaction, text: 'Only fetch the selected message after matching.' })
    ).toEqual({
      kind: 'STORE',
      channelId: 'C1',
      event: {
        connectionId: 'slack',
        providerEventId: 'Ev-react',
        payload: {
          version: 1,
          provider: 'SLACK',
          workspaceId: 'T1',
          appId: 'A1',
          channelId: 'C1',
          actorId: 'U-reactor',
          messageAuthorId: 'U-author',
          action: 'reaction_added',
          emoji: 'mag',
          reactionTs: '1700000009.123456',
          messageTs: '1700000000.000100',
          occurredAt: '2023-11-14T22:13:29.123Z',
          observedAt: observedAt.toISOString(),
          sourceUrl: 'https://slack.com/archives/C1/p1700000000000100',
        },
      },
    });
  });

  it('ignores non-message reactions and malformed timestamps', () => {
    expect(classify({ ...reaction, item: { type: 'file', file: 'F1' } })).toMatchObject({
      kind: 'IGNORE',
    });
    expect(classify({ ...reaction, event_ts: '1700000000' })).toEqual({
      kind: 'IGNORE',
      reason: 'INVALID_PAYLOAD',
    });
  });

  it('rejects foreign app and workspace envelopes first', () => {
    expect(classify(reaction, 'A2')).toEqual({ kind: 'REJECT', reason: 'SLACK_APP_MISMATCH' });
    expect(classify(reaction, 'A1', 'T2')).toEqual({
      kind: 'REJECT',
      reason: 'SLACK_WORKSPACE_MISMATCH',
    });
  });
});
