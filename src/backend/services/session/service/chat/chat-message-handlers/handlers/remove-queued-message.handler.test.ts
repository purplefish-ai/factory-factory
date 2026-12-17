import { expect, it, vi } from 'vitest';
import { createRemoveQueuedMessageHandler } from './remove-queued-message.handler';
it.each(['cancelled', 'already_started', 'stale'])(
  'publishes cancellation only if the durable comparison succeeded (%s)',
  async (result) => {
    const emitDelta = vi.fn();
    const cancelHuman = vi.fn().mockResolvedValue(result);
    const handler = createRemoveQueuedMessageHandler({ domain: { emitDelta }, cancelHuman });
    const { replies } = await handler(
      { sessionId: 's', workingDir: '/tmp' },
      { type: 'remove_queued_message', messageId: 'msg' }
    );
    expect(cancelHuman).toHaveBeenCalledWith('s', 'msg');
    if (result === 'cancelled') {
      expect(emitDelta).toHaveBeenCalledWith(
        's',
        expect.objectContaining({ newState: 'CANCELLED' })
      );
      expect(replies).toEqual([]);
    } else {
      expect(emitDelta).not.toHaveBeenCalled();
      expect(replies).toEqual([
        {
          type: 'error',
          error:
            result === 'stale'
              ? { kind: 'message_not_queued' }
              : { kind: 'queue_input_invalid', reason: 'Delivery may already be underway.' },
        },
      ]);
    }
  }
);
