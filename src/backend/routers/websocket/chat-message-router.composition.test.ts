import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultApplicationDependencies } from '@/backend/app-context';
import {
  sessionLifecycleService,
  sessionDispatchService,
  sessionBackgroundDeliveryService,
  sessionDomainService,
} from '@/backend/services/session';
import { WorkspaceStatus } from '@/shared/core';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createChatMessageRouterForApplication } from './chat-message-router';
const services = createDefaultApplicationDependencies().services;
const router = createChatMessageRouterForApplication(services);

describe('chat router application composition', () => {
  afterEach(() => {
    sessionDomainService.clearAllSessions();
    vi.restoreAllMocks();
  });
  it('filters chat-only startup options before calling the shared lifecycle service', async () => {
    vi.spyOn(sessionLifecycleService, 'getSessionOptions').mockResolvedValue({
      workingDir: '/tmp/worktree',
      resumeProviderSessionId: undefined,
      model: 'sonnet',
      workspaceStatus: WorkspaceStatus.READY,
    });
    const getOrCreateSessionClient = vi
      .spyOn(sessionLifecycleService, 'getOrCreateSessionClient')
      .mockResolvedValue(unsafeCoerce({ sessionId: 'session-1' }));

    await router.handleMessage('session-1', '/tmp/worktree', {
      type: 'start',
      thinkingEnabled: true,
      planModeEnabled: true,
      selectedModel: 'opus',
      reasoningEffort: 'high',
    });

    expect(getOrCreateSessionClient).toHaveBeenCalledOnce();
    expect(getOrCreateSessionClient).toHaveBeenCalledWith('session-1', {
      thinkingEnabled: true,
      model: 'opus',
      reasoningEffort: 'high',
    });
  });

  it('routes user queue, manual resume, and stop requests through the public dispatcher', async () => {
    const submitHuman = vi.fn<typeof services.humanPrompts.submitHuman>(
      async ({ sessionId, message }) => {
        sessionDomainService.projectHumanQueue(sessionId, 1, [message]);
        return {
          result: 'inserted',
          position: 0,
          current: {
            sessionId,
            messageId: message.id,
            sequence: 1,
            revision: 0,
            disposition: 'queued',
            attemptId: null,
            groupId: null,
            position: 1,
            retryAt: null,
            message,
          },
        };
      }
    );
    const router = createChatMessageRouterForApplication({
      ...services,
      humanPrompts: { ...services.humanPrompts, submitHuman },
    });
    const dispatch = vi.spyOn(sessionDispatchService, 'tryDispatchNextMessage').mockResolvedValue();
    const resume = vi.spyOn(sessionDispatchService, 'setManualDispatchResume');
    const stop = vi.spyOn(sessionLifecycleService, 'stopSession').mockResolvedValue();
    vi.spyOn(sessionBackgroundDeliveryService, 'captureResumeGuard').mockReturnValue(() => true);
    vi.spyOn(sessionBackgroundDeliveryService, 'userResume').mockResolvedValue();

    await router.handleMessage('queued-session', '/tmp/worktree', {
      type: 'queue_message',
      capability: 'durable-human-prompts-v1',
      generation: 'generation',
      id: 'user-message',
      text: 'hello from the user',
    });
    expect(sessionDomainService.peekNextMessage('queued-session')).toMatchObject({
      id: 'user-message',
      text: 'hello from the user',
    });
    expect(submitHuman).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: 'queued-session', generation: 'generation' })
    );
    await router.handleMessage('queued-session', '/tmp/worktree', {
      type: 'resume_queued_messages',
    });
    await router.handleMessage('queued-session', '/tmp/worktree', {
      type: 'stop',
    });

    expect(dispatch.mock.calls).toEqual([
      ['queued-session'],
      ['queued-session'],
      ['queued-session'],
    ]);
    expect(resume).toHaveBeenCalledExactlyOnceWith('queued-session', true);
    expect(stop).toHaveBeenCalledExactlyOnceWith('queued-session', { reason: 'USER_STOP' });
    expect(sessionDomainService.peekNextMessage('queued-session')?.id).toBe('user-message');
  });
});

it('routes an explicit steer by queued id and returns failures without rejecting the queued message', async () => {
  const steer = vi.spyOn(sessionDispatchService, 'steerQueuedMessage').mockResolvedValue();
  const message = { type: 'steer_queued_message', messageId: 'selected' } as const;
  expect(await router.handleMessage('session', '/tmp/worktree', message)).toEqual({ replies: [] });
  expect(steer).toHaveBeenCalledExactlyOnceWith('session', 'selected');
  steer.mockRejectedValueOnce(new Error('Steering unsupported'));
  expect(await router.handleMessage('session', '/tmp/worktree', message)).toMatchObject({
    replies: [{ type: 'error', error: { kind: 'steer_failed', cause: expect.any(Error) } }],
  });
});

it('reports a stale queued-message id as message_not_queued', async () => {
  vi.restoreAllMocks();
  const result = await router.handleMessage('stale-session', '/tmp/worktree', {
    type: 'steer_queued_message',
    messageId: 'no-longer-queued',
  });
  expect(result).toEqual({ replies: [{ type: 'error', error: { kind: 'message_not_queued' } }] });
});
