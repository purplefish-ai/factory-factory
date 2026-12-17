import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSetModelHandler } from './set-model.handler';

describe('createSetModelHandler', () => {
  const reader = { getChatBarCapabilities: vi.fn() };
  const mutations = { setSessionModel: vi.fn(), setSessionReasoningEffort: vi.fn() };
  const deps = { reader, mutations };

  beforeEach(() => {
    vi.clearAllMocks();
    mutations.setSessionModel.mockResolvedValue(undefined);
    mutations.setSessionReasoningEffort.mockResolvedValue(undefined);
    reader.getChatBarCapabilities.mockResolvedValue({
      provider: 'CODEX',
      model: { enabled: true, options: [], selected: 'gpt-5' },
      reasoning: { enabled: false, options: [] },
      thinking: { enabled: false },
      planMode: { enabled: true },
      attachments: { enabled: false, kinds: [] },
      slashCommands: { enabled: false },
      usageStats: { enabled: false, contextWindow: false },
      rewind: { enabled: false },
    });
  });

  it('applies model and reasoning effort when provided', async () => {
    const handler = createSetModelHandler(deps);

    const outcome = await handler(
      {
        sessionId: 'session-1',
        workingDir: '/tmp/project',
      },
      {
        type: 'set_model',
        model: 'gpt-5.3-codex',
        reasoningEffort: 'high',
      }
    );

    expect(mutations.setSessionModel).toHaveBeenCalledWith('session-1', 'gpt-5.3-codex', 'user');
    expect(mutations.setSessionReasoningEffort).toHaveBeenCalledWith('session-1', 'high', 'user');
    expect(reader.getChatBarCapabilities).toHaveBeenCalledWith('session-1');
    expect(outcome).toEqual({
      replies: [
        {
          type: 'chat_capabilities',
          capabilities: {
            provider: 'CODEX',
            model: { enabled: true, options: [], selected: 'gpt-5' },
            reasoning: { enabled: false, options: [] },
            thinking: { enabled: false },
            planMode: { enabled: true },
            attachments: { enabled: false, kinds: [] },
            slashCommands: { enabled: false },
            usageStats: { enabled: false, contextWindow: false },
            rewind: { enabled: false },
          },
        },
      ],
    });
  });

  it('does not update reasoning effort when field is omitted', async () => {
    const handler = createSetModelHandler(deps);

    const outcome = await handler(
      {
        sessionId: 'session-1',
        workingDir: '/tmp/project',
      },
      {
        type: 'set_model',
        model: 'gpt-5.3-codex',
      }
    );

    expect(mutations.setSessionModel).toHaveBeenCalledWith('session-1', 'gpt-5.3-codex', 'user');
    expect(mutations.setSessionReasoningEffort).not.toHaveBeenCalled();
    expect(reader.getChatBarCapabilities).toHaveBeenCalledWith('session-1');
    expect(outcome.replies).toHaveLength(1);
  });

  it('does not submit a model edit for a reasoning-only request', async () => {
    await createSetModelHandler(deps)(
      { sessionId: 'session-1', workingDir: '/tmp/project' },
      {
        type: 'set_model',
        reasoningEffort: 'high',
      }
    );
    expect(mutations.setSessionModel).not.toHaveBeenCalled();
    expect(mutations.setSessionReasoningEffort).toHaveBeenCalledWith('session-1', 'high', 'user');
  });

  it.each([undefined, 'model-request'])(
    'returns the model failure with requester correlation %s',
    async (requestId) => {
      const handler = createSetModelHandler(deps);
      mutations.setSessionModel.mockRejectedValue(new Error('boom'));

      const outcome = await handler(
        {
          sessionId: 'session-1',
          workingDir: '/tmp/project',
        },
        {
          type: 'set_model',
          ...(requestId !== undefined ? { requestId } : {}),
          model: 'gpt-5.3-codex',
          reasoningEffort: 'high',
        }
      );

      expect(outcome.replies).toEqual([
        {
          type: 'error',
          error: { kind: 'set_model_failed', cause: new Error('boom') },
          ...(requestId !== undefined ? { requestId } : {}),
        },
      ]);
    }
  );
});
