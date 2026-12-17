import { describe, expect, it } from 'vitest';
import { ChatMessageSchema } from './chat-message.schema';

describe('ChatMessageSchema', () => {
  it('accepts queue_message with attachments and settings', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'queue_message',
      id: 'msg-1',
      text: 'Hello',
      attachments: [
        {
          id: 'att-1',
          name: 'note.txt',
          type: 'text/plain',
          size: 12,
          data: 'SGVsbG8=',
        },
      ],
      settings: {
        selectedModel: 'opus',
        reasoningEffort: null,
        thinkingEnabled: false,
        planModeEnabled: true,
      },
    });

    expect(result.success).toBe(true);
  });

  it('rejects queue_message without id', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'queue_message',
      text: 'missing id',
    });

    expect(result.success).toBe(false);
  });

  it('rejects question_response as unsupported legacy message type', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'question_response',
      requestId: 'req-1',
      answers: { question1: ['a', 'b'] },
    });

    expect(result.success).toBe(false);
  });

  it.each([
    { type: 'set_model', model: 'sonnet' },
    { type: 'set_config_option', configId: 'model', value: 'sonnet' },
  ])('preserves request correlation for $type', (command) => {
    expect(ChatMessageSchema.parse({ ...command, requestId: 'selection-123' })).toEqual({
      ...command,
      requestId: 'selection-123',
    });
    expect(ChatMessageSchema.safeParse({ ...command, requestId: '' }).success).toBe(false);
    expect(ChatMessageSchema.safeParse({ ...command, requestId: 123 }).success).toBe(false);
  });

  it('accepts set_thinking_budget with null', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'set_thinking_budget',
      max_tokens: null,
    });

    expect(result.success).toBe(true);
  });

  it('rejects rewind_files as unsupported legacy message type', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'rewind_files',
      userMessageId: 'user-msg-123',
      dryRun: true,
    });

    expect(result.success).toBe(false);
  });

  it.each([
    [128, true],
    [129, false],
  ] as const)('bounds load correlation IDs at %s characters', (length, accepted) => {
    expect(
      ChatMessageSchema.safeParse({ type: 'load_session', loadRequestId: 'é'.repeat(length) })
        .success
    ).toBe(accepted);
  });

  it('accepts load_session with optional loadRequestId', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'load_session',
      loadRequestId: 'load-123',
    });

    expect(result.success).toBe(true);
  });

  it.each([
    ['no digests', [], true],
    ['sixteen digests', Array.from({ length: 16 }, (_, index) => `v1:${index}`), true],
    ['seventeen digests', Array.from({ length: 17 }, (_, index) => `v1:${index}`), false],
    ['an empty digest', [''], false],
    ['an oversized digest', ['x'.repeat(129)], false],
  ])('bounds the cached metadata a load offers: %s', (_label, digests, accepted) => {
    expect(
      ChatMessageSchema.safeParse({
        type: 'load_session',
        loadRequestId: 'load-123',
        cachedMetadata: { digests },
      }).success
    ).toBe(accepted);
  });

  it('accepts resume_queued_messages', () => {
    const result = ChatMessageSchema.safeParse({
      type: 'resume_queued_messages',
    });

    expect(result.success).toBe(true);
  });
});

it('accepts explicit steering of a queued id and rejects missing ids', () => {
  expect(
    ChatMessageSchema.safeParse({ type: 'steer_queued_message', messageId: 'selected' }).success
  ).toBe(true);
  expect(ChatMessageSchema.safeParse({ type: 'steer_queued_message' }).success).toBe(false);
  expect(ChatMessageSchema.safeParse({ type: 'steer_queued_message', messageId: '' }).success).toBe(
    false
  );
});

it('reserves initial IDs and preserves negotiated admission fields', () => {
  const frame = {
    type: 'queue_message',
    id: 'msg-2',
    text: 'follow-up',
    replaces: 'msg-1',
    generation: 'server',
    capability: 'durable-human-prompts-v1',
  };
  expect(ChatMessageSchema.parse(frame)).toEqual(frame);
  for (const field of ['id', 'replaces']) {
    expect(ChatMessageSchema.safeParse({ ...frame, [field]: 'initial-session' }).success).toBe(
      false
    );
  }
});
