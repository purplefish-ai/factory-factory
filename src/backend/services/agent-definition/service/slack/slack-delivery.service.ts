import { createHash } from 'node:crypto';
import { ApplicationError } from '@/backend/lib/application-error';
import { slackConnectionAccessor } from '@/backend/services/agent-definition/resources/slack/slack-connection.accessor';
import { slackThreadDeliveryAccessor as delivery } from '@/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor';
import { slackDeliveryStatusSchema } from '@/shared/slack-delivery';
import type { AgentSlackDelivery } from '@prisma-gen/client';
import { slackMessagePermalink } from './slack-event-message';
import { postSlackMessage, slackPostTimeoutMs } from './slack-post-message';

type DeliveryAddress = {
  id: string;
  connectionId: string;
  workspaceId: string;
  appId: string;
  channelId: string;
  threadRootTs: string;
  reactorId: string;
  canReply: boolean;
  notifyOutcome: boolean;
  notifyQuestion: boolean;
  ffWorkspaceId: string | null;
  triggerLabel: string;
};

type ThreadReply = {
  message: string;
  kind: 'QUESTION' | 'FINDING' | 'FINAL';
  replyKey: string;
};

type DueNotification = Awaited<ReturnType<typeof delivery.dueNotifications>>[number];

function replyReceipt(row: AgentSlackDelivery | null) {
  if (!row) {
    throw new ApplicationError('NOT_FOUND', 'This Slack delivery no longer exists.');
  }
  return {
    status: slackDeliveryStatusSchema.parse(row.status),
    permalink: row.permalink,
    slackMessageTs: row.slackMessageTs,
    reasonCode: row.reasonCode,
  };
}

function notificationText(
  attempt: DueNotification,
  address: DeliveryAddress,
  origin: string | undefined
) {
  const { run, runId } = attempt.binding;
  const status =
    attempt.lane === 'QUESTION_DM'
      ? 'asked a question in the Slack thread'
      : run.status === 'FAILED'
        ? 'could not finish'
        : 'finished';
  const label = address.triggerLabel
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const location =
    origin && address.ffWorkspaceId
      ? `<${origin}/projects/${encodeURIComponent(run.agentDefinition.project.slug)}/workspaces/${encodeURIComponent(address.ffWorkspaceId)}|Open Factory Factory workspace>`
      : `Factory Factory run ${runId}`;
  return `Factory Factory · ${label} ${status}.\n${location}`;
}

export function createSlackDeliveryService(
  decrypt: (value: string) => string,
  request: typeof fetch = fetch
) {
  async function currentToken(address: DeliveryAddress) {
    const connection = await slackConnectionAccessor.get(address.connectionId);
    if (
      !(connection?.isEnabled && connection.credentialsEncrypted) ||
      connection.externalId !== address.workspaceId ||
      connection.appId !== address.appId
    ) {
      return null;
    }
    try {
      return decrypt(connection.credentialsEncrypted);
    } catch {
      return null;
    }
  }

  function settleUnsent(attempt: AgentSlackDelivery, reasonCode: string) {
    return delivery.settle(attempt, { status: 'SUPPRESSED', reasonCode }, new Date());
  }

  async function prepareSend(
    attempt: AgentSlackDelivery,
    address: DeliveryAddress,
    authorize: () => Promise<DeliveryAddress | null>,
    reasons: { notConnected: string; revoked: string; releaseWhenRevoked?: boolean }
  ) {
    const token = await currentToken(address);
    if (!token) {
      return { ready: false as const, row: await settleUnsent(attempt, reasons.notConnected) };
    }
    const deadline = await delivery.prepareDispatch(attempt);
    if (!deadline) {
      return { ready: false as const, row: await settleUnsent(attempt, 'SLACK_ATTEMPT_EXPIRED') };
    }
    const current = await authorize();
    if (current?.id !== address.id) {
      const row = reasons.releaseWhenRevoked
        ? await delivery.releaseUnsentFollowupNotice(attempt)
        : await settleUnsent(attempt, reasons.revoked);
      return { ready: false as const, row };
    }
    if (Date.now() + slackPostTimeoutMs >= deadline.getTime()) {
      return { ready: false as const, row: await settleUnsent(attempt, 'SLACK_ATTEMPT_EXPIRED') };
    }
    return { ready: true as const, token, current };
  }

  async function sendNotification(
    candidate: DueNotification,
    readCurrent: (runId: string) => Promise<DeliveryAddress | null>,
    origin: string | undefined,
    signal: AbortSignal
  ) {
    const now = new Date();
    const attempt = await delivery.claimNotification(candidate.id, now);
    if (!attempt) {
      return;
    }
    const authorize = async () => {
      const address = await readCurrent(candidate.binding.runId);
      const allowed =
        candidate.lane === 'OUTCOME_DM' ? address?.notifyOutcome : address?.notifyQuestion;
      return allowed && address?.id === candidate.bindingId ? address : null;
    };
    const address = await authorize();
    if (!address || now.getTime() - candidate.createdAt.getTime() > delivery.notificationWindowMs) {
      await settleUnsent(attempt, 'SLACK_NOTIFICATION_UNAVAILABLE');
      return;
    }
    const prepared = await prepareSend(attempt, address, authorize, {
      notConnected: 'SLACK_NOTIFICATION_NOT_CONNECTED',
      revoked: 'SLACK_NOTIFICATION_UNAVAILABLE',
    });
    if (!prepared.ready) {
      return;
    }
    if (signal.aborted) {
      await delivery.settle(
        attempt,
        { status: 'RETRYABLE', reasonCode: 'SLACK_NOTIFICATION_DEFERRED', retryAfterMs: 5000 },
        new Date()
      );
      return;
    }
    const result = await postSlackMessage(
      request,
      prepared.token,
      {
        channel: prepared.current.reactorId,
        text: notificationText(candidate, prepared.current, origin),
      },
      signal
    );
    await delivery.settle(
      attempt,
      result.status === 'SENT' ? { ...result, permalink: null } : result,
      new Date()
    );
  }

  return {
    async postFollowupNotice({
      binding,
      deliveryKey,
      authorize,
      signal,
    }: {
      binding: DeliveryAddress;
      deliveryKey: string;
      authorize: () => Promise<DeliveryAddress | null>;
      signal: AbortSignal;
    }) {
      if (signal.aborted) {
        return;
      }
      const attempt = await delivery.claimFollowupNotice(binding.id, deliveryKey, new Date());
      if (!attempt) {
        return;
      }
      const prepared = await prepareSend(attempt, binding, authorize, {
        notConnected: 'SLACK_THREAD_NOT_CONNECTED',
        revoked: 'SLACK_FOLLOWUP_REVOKED',
        releaseWhenRevoked: true,
      });
      if (!prepared.ready) {
        return;
      }
      const result = signal.aborted
        ? {
            status: 'RETRYABLE' as const,
            reasonCode: 'SLACK_FOLLOWUP_DEFERRED',
            retryAfterMs: 5000,
          }
        : await postSlackMessage(
            request,
            prepared.token,
            {
              channel: prepared.current.channelId,
              threadTs: prepared.current.threadRootTs,
              text: 'Factory Factory is linked to this thread. Eligible replies continue the existing workspace and may be sent to its configured AI provider.',
            },
            signal
          );
      await delivery.settle(
        attempt,
        result.status === 'SENT'
          ? {
              ...result,
              permalink: slackMessagePermalink(
                result.slackChannelId,
                result.slackMessageTs,
                prepared.current.threadRootTs
              ),
            }
          : result,
        new Date()
      );
    },
    async replyToThread({
      binding,
      input,
      authorize,
    }: {
      binding: DeliveryAddress;
      input: ThreadReply;
      authorize: () => Promise<DeliveryAddress | null>;
    }) {
      if (!binding.canReply) {
        throw new ApplicationError('PRECONDITION_FAILED', 'This Slack thread is read only.');
      }
      const claim = await delivery.claimThread({
        bindingId: binding.id,
        deliveryKey: input.replyKey,
        kind: input.kind,
        contentDigest: createHash('sha256').update(input.message).digest('hex'),
        now: new Date(),
      });
      if (!claim.claimed) {
        return replyReceipt(claim.row);
      }
      const current = await authorize();
      if (!current?.canReply || current.id !== binding.id) {
        return replyReceipt(await settleUnsent(claim.row, 'SLACK_THREAD_REPLY_REVOKED'));
      }
      const prepared = await prepareSend(
        claim.row,
        current,
        async () => {
          const address = await authorize();
          return address?.canReply ? address : null;
        },
        {
          notConnected: 'SLACK_THREAD_NOT_CONNECTED',
          revoked: 'SLACK_THREAD_REPLY_REVOKED',
        }
      );
      if (!prepared.ready) {
        return replyReceipt(prepared.row);
      }
      const result = await postSlackMessage(request, prepared.token, {
        channel: prepared.current.channelId,
        threadTs: prepared.current.threadRootTs,
        text: input.message,
      });
      const saved = await delivery.settle(
        claim.row,
        result.status === 'SENT'
          ? {
              ...result,
              permalink: slackMessagePermalink(
                result.slackChannelId,
                result.slackMessageTs,
                current.threadRootTs
              ),
            }
          : result,
        new Date()
      );
      return replyReceipt(saved);
    },
    async reconcileNotifications({
      readCurrent,
      origin,
      signal,
    }: {
      readCurrent: (runId: string) => Promise<DeliveryAddress | null>;
      origin: string | undefined;
      signal: AbortSignal;
    }) {
      const now = new Date();
      await delivery.expireSending(now);
      if (signal.aborted) {
        return;
      }
      await delivery.discoverNotifications(now);
      for (const candidate of await delivery.dueNotifications(now)) {
        if (signal.aborted) {
          break;
        }
        await sendNotification(candidate, readCurrent, origin, signal);
      }
    },
    markReviewed: delivery.markReviewed,
  };
}
