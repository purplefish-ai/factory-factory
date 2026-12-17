import { describe, expect, it, vi } from 'vitest';
import { sessionCommandFactories } from '@/backend/services/session';
import { EMPTY_CHAT_BAR_CAPABILITIES } from '@/shared/chat-capabilities';
import { createChatCommandRegistry } from './chat-message-router';
import { createChatRouterServices } from './chat-message-router.test-helpers';

describe('socket-free command registry', () => {
  it('uses the supplied application capabilities for every migrated command', async () => {
    const services = createChatRouterServices(sessionCommandFactories);
    const { reader, mutations } = services.config;
    const respondToPermission = vi.fn(() => true);
    const registry = createChatCommandRegistry({
      ...services,
      permission: { respondToPermission },
    });
    const context = { sessionId: 'injected-session', workingDir: '/injected/worktree' };
    expect(
      await registry.set_model(context, {
        type: 'set_model',
        model: 'chosen',
        reasoningEffort: null,
      })
    ).toEqual({
      replies: [{ type: 'chat_capabilities', capabilities: EMPTY_CHAT_BAR_CAPABILITIES }],
    });
    await registry.set_thinking_budget(context, { type: 'set_thinking_budget', max_tokens: 12 });
    await registry.set_config_option(context, {
      type: 'set_config_option',
      configId: 'mode',
      value: 'plan',
    });
    await registry.permission_response(context, {
      type: 'permission_response',
      requestId: 'request',
      optionId: 'allow',
    });
    expect(mutations.setSessionModel).toHaveBeenCalledWith('injected-session', 'chosen', 'user');
    expect(mutations.setSessionReasoningEffort).toHaveBeenCalledWith(
      'injected-session',
      null,
      'user'
    );
    expect(reader.getChatBarCapabilities).toHaveBeenCalledWith('injected-session');
    expect(mutations.setSessionThinkingBudget).toHaveBeenCalledWith('injected-session', 12);
    expect(mutations.setSessionConfigOption).toHaveBeenCalledWith(
      'injected-session',
      'mode',
      'plan'
    );
    expect(respondToPermission).toHaveBeenCalledWith(
      'injected-session',
      'request',
      'allow',
      undefined
    );
  });
});

it('routes execution commands using injected application capabilities and typed outcomes', async () => {
  const guard = () => true;
  const backgroundDelivery = {
    captureResumeGuard: vi.fn(() => guard),
    userResume: vi.fn().mockResolvedValue(undefined),
  };
  const domain = {
    markError: vi.fn(),
    emitDelta: vi.fn(),
  };
  const lifecycle = {
    getSessionOptions: vi.fn().mockResolvedValue({ workspaceStatus: 'READY' }),
    stopSession: vi.fn().mockResolvedValue(undefined),
  };
  const clearPendingRequest = vi.fn();
  const submitHuman = vi.fn().mockResolvedValue({
    result: 'inserted',
    position: 0,
    current: { message: { id: 'queued', text: 'human', settings: {} } },
  });
  const cancelHuman = vi.fn().mockResolvedValue('cancelled');
  const tryDispatchNextMessage = vi.fn().mockResolvedValue(undefined);
  const setManualDispatchResume = vi.fn();
  const getOrCreateSessionClient = vi.fn().mockResolvedValue(undefined);
  const registry = createChatCommandRegistry({
    ...createChatRouterServices(sessionCommandFactories),
    execution: {
      backgroundDelivery,
      domain,
      lifecycle,
      clearPendingRequest,
      submitHuman,
      cancelHuman,
    },
    startup: { getSessionClient: vi.fn(), getOrCreateSessionClient },
    permission: { respondToPermission: vi.fn() },
    dispatch: {
      steerQueuedMessage: vi.fn(),
      tryDispatchNextMessage,
      setManualDispatchResume,
    },
  });
  const context = { sessionId: 'injected-execution', workingDir: '/injected' };
  expect(await registry.start(context, { type: 'start', model: 'requested' })).toEqual({
    replies: [],
  });
  expect(await registry.user_input(context, { type: 'user_input', text: 'direct' })).toEqual({
    replies: [
      {
        type: 'error',
        error: { kind: 'queue_input_invalid', reason: expect.stringMatching(/upgrade/i) },
      },
    ],
  });
  expect(
    await registry.queue_message(context, {
      type: 'queue_message',
      capability: 'durable-human-prompts-v1',
      generation: 'generation',
      id: 'queued',
      text: 'human',
    })
  ).toEqual({ replies: [] });
  expect(
    await registry.remove_queued_message(context, {
      type: 'remove_queued_message',
      messageId: 'queued',
    })
  ).toEqual({ replies: [] });
  expect(
    await registry.resume_queued_messages(context, { type: 'resume_queued_messages' })
  ).toEqual({ replies: [] });
  expect(await registry.stop(context, { type: 'stop' })).toEqual({ replies: [] });
  expect(getOrCreateSessionClient).toHaveBeenCalledWith(
    'injected-execution',
    expect.objectContaining({ model: 'requested' })
  );
  expect(submitHuman).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      sessionId: 'injected-execution',
      message: expect.objectContaining({ id: 'queued', text: 'human' }),
    })
  );
  expect(cancelHuman).toHaveBeenCalledWith('injected-execution', 'queued');
  expect(domain.emitDelta).toHaveBeenCalledTimes(2);
  expect(setManualDispatchResume).toHaveBeenCalledWith('injected-execution', true);
  expect(lifecycle.stopSession).toHaveBeenCalledWith('injected-execution', { reason: 'USER_STOP' });
  expect(clearPendingRequest).toHaveBeenCalledWith('injected-execution');
  expect(tryDispatchNextMessage).toHaveBeenCalledTimes(3);
  expect(backgroundDelivery.userResume).toHaveBeenCalledTimes(3);
  expect(backgroundDelivery.userResume).toHaveBeenNthCalledWith(3, 'injected-execution', guard);
});
