import { useState } from 'react';
import { ConfirmDialog } from '@/client/components/confirm-dialog';
import { Disclosure } from '@/client/components/disclosure';
import { StatusCallout } from '@/client/components/status-callout';
import { Timestamp } from '@/client/components/timestamp';
import { Button } from '@/components/ui/button';
import type { PromptReview } from './pending-submissions';

export function DeliveryNotice({ review }: { review: PromptReview }) {
  const [confirm, setConfirm] = useState(false);
  const { failure, hold, startNew, resume, busy } = review;
  const missing = hold === 'missing';
  const recovered = failure?.state === 'recovered';
  const label = missing
    ? 'Conversation unavailable'
    : recovered
      ? 'Message sent'
      : hold
        ? 'Delivery paused'
        : 'Retrying delivery…';
  return (
    <StatusCallout
      role="status"
      tone={recovered ? 'success' : 'warning'}
      size="sm"
      title={label}
      action={
        hold &&
        resume && (
          <>
            <Button size="sm" disabled={busy} onClick={() => void resume()}>
              {missing ? 'Retry restore' : 'Retry'}
            </Button>
            {startNew && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setConfirm(true)}>
                Start new conversation
              </Button>
            )}
          </>
        )
      }
    >
      {hold && <p>Your messages are queued.</p>}
      {failure && (
        <Disclosure
          className="mt-1"
          summary={failure.count === 1 ? 'Details' : `${failure.count} failures`}
        >
          <p>
            {failure.code === 'missing'
              ? 'The agent couldn’t find this conversation.'
              : failure.code === 'startup'
                ? 'The agent couldn’t start.'
                : 'The message was blocked before sending.'}
          </p>
          <Timestamp value={failure.firstAt} format="datetime" precision="second" />
          {failure.count > 1 && (
            <>
              {' '}
              – <Timestamp value={failure.lastAt} format="datetime" precision="second" />
            </>
          )}
        </Disclosure>
      )}
      {startNew && (
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title="Start a new conversation?"
          description="Queued messages will be sent without the previous conversation’s context."
          confirmText="Start new conversation"
          onConfirm={() => {
            setConfirm(false);
            void startNew();
          }}
        />
      )}
    </StatusCallout>
  );
}
