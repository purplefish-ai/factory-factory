import { expect, it, vi } from 'vitest';
import { deferred } from '@/test-utils/deferred';
import { createQueueMessageHandler } from './queue-message.handler';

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
  { generation: undefined },
  { capability: undefined },
  { attachments: [{ name: 'bad', id: 'x', type: 'image/png', size: 0, data: '' }] },
])('rejects invalid or legacy input before any effect %o', async (change) => {
  const { handler, submitHuman, emitDelta, dispatch } = harness();
  expect((await handler(context, { ...frame, ...change })).replies).toMatchObject([
    { type: 'error' },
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
