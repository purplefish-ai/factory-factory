import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getTranscriptSnapshot: vi.fn(),
  isSessionRunning: vi.fn(),
  sendSessionMessage: vi.fn(),
}));

vi.mock('@/backend/services/session/service/acp', () => ({
  acpRuntimeManager: {
    isSessionRunning: mocks.isSessionRunning,
  },
}));

vi.mock('@/backend/services/session/service/composition/session-services', () => ({
  sessionService: {
    sendSessionMessage: mocks.sendSessionMessage,
  },
}));

vi.mock('@/backend/services/session/service/store/session-domain.service', () => ({
  sessionDomainService: {
    getTranscriptSnapshot: mocks.getTranscriptSnapshot,
  },
}));

import { sessionInterceptorBridge } from './interceptor.bridge';

describe('sessionInterceptorBridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('maps transcript entries into interceptor conversation history', () => {
    mocks.getTranscriptSnapshot.mockReturnValue([
      {
        source: 'user',
        text: 'plain user text',
        timestamp: '2026-02-27T00:00:00.000Z',
      },
      {
        source: 'assistant',
        id: 'source-reply',
        timestamp: '2026-02-27T00:01:00.000Z',
        message: {
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'chunk one' },
              { type: 'image', mimeType: 'image/png', data: 'abc' },
              { type: 'text', text: 'chunk two' },
            ],
          },
        },
      },
      {
        source: 'assistant',
        timestamp: '2026-02-27T00:02:00.000Z',
        message: {
          type: 'assistant',
          message: {
            content: 'single assistant string',
          },
        },
      },
      {
        source: 'assistant',
        timestamp: '2026-02-27T00:03:00.000Z',
        message: { type: 'tool' },
      },
    ]);

    expect(
      sessionInterceptorBridge.getSessionConversationHistory('session-1', '/tmp/work')
    ).toEqual([
      {
        type: 'user',
        content: 'plain user text',
        timestamp: '2026-02-27T00:00:00.000Z',
      },
      {
        type: 'assistant',
        uuid: 'source-reply',
        content: 'chunk one\nchunk two',
        timestamp: '2026-02-27T00:01:00.000Z',
      },
      {
        type: 'assistant',
        content: 'single assistant string',
        timestamp: '2026-02-27T00:02:00.000Z',
      },
    ]);
  });
});

it('keeps interactive fields, answers and tool output out of metadata input', () => {
  const timestamp = '2026-10-02T12:00:00Z';
  mocks.getTranscriptSnapshot.mockReturnValue([
    {
      source: 'agent',
      id: 'tool',
      timestamp,
      message: {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              name: 'AskUserQuestion',
              input: { questions: [{ question: 'Private prompt', isSecret: true }] },
            },
          ],
        },
      },
    },
    {
      source: 'agent',
      id: 'answer',
      timestamp,
      message: {
        type: 'question_response',
        questionResponse: { questions: [{ answers: ['private answer'] }] },
      },
    },
    {
      source: 'agent',
      id: 'tool-output',
      timestamp,
      message: {
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'private output' }] },
      },
    },
    {
      source: 'agent',
      id: 'final',
      timestamp,
      message: {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'Report delivered.' }] },
      },
    },
  ]);
  expect(sessionInterceptorBridge.getSessionConversationHistory('s', '')).toEqual([
    { type: 'assistant', uuid: 'final', timestamp, content: 'Report delivered.' },
  ]);
});

it('preserves a human handoff across automated confirmations and resumes on a follow-up', () => {
  const reply = (content: string) => ({
    source: 'agent',
    message: { type: 'assistant', message: { content } },
  });
  const transcript = [
    { source: 'user', text: 'Ship the fix' },
    reply('Restart the takeoff'),
    { source: 'agent', message: { type: 'pr_update', text: 'PR merged' } },
    reply('Merge confirmed'),
    { source: 'user', id: 'workspace-notification-1', text: 'New status' },
    reply('Noted'),
    {
      source: 'user',
      id: 'restored',
      text: '[Message from child workspace "test"]: New status\n\n<!-- factory-factory-workspace-notification:2 -->',
    },
    reply('Also noted'),
  ];
  mocks.getTranscriptSnapshot.mockReturnValue(transcript);
  const history = () =>
    sessionInterceptorBridge.getSessionConversationHistory('s', '').map((row) => row.content);
  expect(history()).toEqual(['Ship the fix', 'Restart the takeoff']);
  transcript.push({ source: 'user', text: 'Where?' }, reply('Open Actions'));
  expect(history()).toEqual(['Ship the fix', 'Restart the takeoff', 'Where?', 'Open Actions']);
});
