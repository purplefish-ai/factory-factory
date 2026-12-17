import { expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createQueueMessageHandler } from './queue-message.handler';

const warn = vi.hoisted(() => vi.fn());
vi.mock('@/backend/services/logger.service', () => ({ createLogger: () => ({ warn }) }));

const context = { sessionId: 's', workingDir: '/tmp' };
const frame = {
  type: 'queue_message',
  id: 'msg',
  text: 'hello',
  generation: 'gen',
  capability: 'durable-human-prompts-v1',
} as const;
function harness() {
  const submitHuman = vi.fn();
  const emitDelta = vi.fn();
  const dispatch = vi.fn();
  const userResume = vi.fn().mockResolvedValue(undefined);
  const handler = createQueueMessageHandler({
    domain: { emitDelta },
    submitHuman,
    tryDispatchNextMessage: dispatch,
    backgroundDelivery: { captureResumeGuard: () => () => true, userResume },
  });
  return { handler, submitHuman, emitDelta, dispatch, userResume };
}
it.each([
  { id: '' },
  { text: '  ' },
  { id: 'initial-x' },
  { id: 'pr-event-fake' },
  { id: 'workspace-notification-fake' },
  { id: 'workspace-mail-wake-fake' },
  { replaces: 'workspace-mail-wake-fake' },
  { replaces: 'pr-event-fake' },
  { source: unsafeCoerce<never>({ type: 'pr_event' }) },
  { generation: undefined },
  { capability: undefined },
  { attachments: [{ name: 'bad', id: 'x', type: 'image/png', size: 0, data: '' }] },
])('rejects invalid or legacy input before any effect %o', async (change) => {
  const { handler, submitHuman, emitDelta, dispatch } = harness();
  const input = { ...frame, ...change };
  expect((await handler(context, input)).replies).toMatchObject([
    input.id
      ? {
          type: 'message_state_changed',
          id: input.id,
          newState: 'REJECTED',
          errorMessage: expect.any(String),
        }
      : { type: 'error', error: { kind: 'queue_input_invalid' } },
  ]);
  expect(submitHuman).not.toHaveBeenCalled();
  expect(emitDelta).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});
it('acknowledges committed input before dispatch and never resumes for a duplicate', async () => {
  const { handler, submitHuman, emitDelta, dispatch, userResume } = harness();
  const gate = deferred();
  const receipt = { position: 0, current: { message: { ...frame, settings: {} } } };
  submitHuman
    .mockImplementationOnce(async () => {
      await gate.promise;
      return { ...receipt, result: 'inserted' };
    })
    .mockResolvedValueOnce({ ...receipt, result: 'duplicate' });
  const pending = handler(context, frame);
  expect(emitDelta).not.toHaveBeenCalled();
  gate.resolve();
  await pending;
  expect(emitDelta).toHaveBeenCalledBefore(dispatch);
  expect((await handler(context, frame)).replies).toMatchObject([
    { type: 'session_delta', data: { id: 'msg', newState: 'ACCEPTED' } },
  ]);
  expect(dispatch).toHaveBeenCalledOnce();
  expect(userResume).toHaveBeenCalledOnce();
});

it('acknowledges retries after the message has left the queue without resuming work', async () => {
  const { handler, submitHuman, emitDelta, dispatch, userResume } = harness();
  submitHuman.mockResolvedValue({
    position: -1,
    current: { message: { ...frame, settings: {} } },
    result: 'duplicate',
  });
  expect((await handler(context, frame)).replies).toEqual([
    {
      type: 'session_delta',
      data: { type: 'message_state_changed', id: 'msg', newState: 'ACCEPTED' },
    },
  ]);
  expect(emitDelta).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
  expect(userResume).not.toHaveBeenCalled();
});

it('reports a background resume failure without logging prompt contents', async () => {
  const { handler, submitHuman, userResume } = harness();
  submitHuman.mockResolvedValue({
    position: -1,
    current: { message: { ...frame, settings: {} } },
    result: 'inserted',
  });
  userResume.mockRejectedValue(Object.assign(new Error('private prompt'), { code: 'P2028' }));
  await handler(context, frame);
  expect(warn).toHaveBeenCalledWith('Background resume deferred', {
    sessionId: 's',
    errorName: 'Error',
    errorCode: 'P2028',
  });
});
