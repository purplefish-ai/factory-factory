import { expect, it, vi } from 'vitest';
import { createResumeQueuedMessagesHandler } from './resume-queued-messages.handler';
import { createStartHandler } from './start.handler';
import { createStopHandler } from './stop.handler';

vi.mock('@/backend/services/session/service/composition/session-core-services', () => {
  throw new Error('Execution commands must use injected lifecycle capabilities');
});
vi.mock('@/backend/services/session/service/delivery/session-background-delivery.service', () => {
  throw new Error('Execution commands must use injected background delivery capabilities');
});

const context = { sessionId: 'plain-session', workingDir: '/tmp/work' };

function pending() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('keeps stop, pending cleanup and retry in their original order', async () => {
  const stop = pending();
  const calls: string[] = [];
  const stopSession = vi.fn(() => {
    calls.push('stop');
    return stop.promise;
  });
  const handler = createStopHandler({
    lifecycle: { stopSession },
    clearPendingRequest: vi.fn(() => {
      calls.push('pending');
    }),
    tryDispatchNextMessage: vi.fn(() => {
      calls.push('dispatch');
      return Promise.resolve();
    }),
  });
  const result = handler(context, { type: 'stop' });
  expect(calls).toEqual(['stop']);
  stop.resolve();
  await expect(result).resolves.toEqual({ replies: [] });
  expect(calls).toEqual(['stop', 'pending', 'dispatch']);
  expect(stopSession).toHaveBeenCalledWith('plain-session', { reason: 'USER_STOP' });
});

it('does not enable manual dispatch when a stop supersedes pending resume', async () => {
  const resume = pending();
  let current = true;
  const dispatch = vi.fn();
  const manual = vi.fn();
  const handler = createResumeQueuedMessagesHandler({
    backgroundDelivery: {
      captureResumeGuard: () => () => current,
      userResume: () => resume.promise,
    },
    setManualDispatchResume: manual,
    tryDispatchNextMessage: dispatch,
  });
  const result = handler(context, { type: 'resume_queued_messages' });
  current = false;
  resume.resolve();
  await expect(result).resolves.toEqual({ replies: [] });
  expect(manual).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

it('returns startup failure as a typed requester error after marking domain state', async () => {
  const cause = new Error('provider unavailable');
  const markError = vi.fn();
  const userResume = vi.fn();
  const handler = createStartHandler({
    lifecycle: { getSessionOptions: vi.fn().mockResolvedValue({ workspaceStatus: 'READY' }) },
    domain: { markError },
    backgroundDelivery: { captureResumeGuard: () => () => true, userResume },
    startupService: {
      getSessionClient: vi.fn(),
      getOrCreateSessionClient: vi.fn().mockRejectedValue(cause),
    },
  });
  await expect(handler(context, { type: 'start' })).resolves.toEqual({
    replies: [{ type: 'error', error: { kind: 'start_failed', cause } }],
  });
  expect(markError).toHaveBeenCalledWith(
    'plain-session',
    'Failed to start agent: provider unavailable'
  );
  expect(userResume).not.toHaveBeenCalled();
});
