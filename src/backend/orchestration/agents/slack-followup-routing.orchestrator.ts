import { ApplicationError } from '@/backend/lib/application-error';
import type {
  slackDeliveryService,
  SlackFollowupInbox,
  SlackThreadReplyEvent,
} from '@/backend/services/agent-definition';
import { createLogger } from '@/backend/services/logger.service';

const logger = createLogger('slack-followup-routing');

type Ports = {
  inbox: Pick<SlackFollowupInbox, 'routes' | 'admit' | 'dueNotices' | 'noticeRoute'>;
  postFollowupNotice: typeof slackDeliveryService.postFollowupNotice;
};

export function createSlackFollowupRouting(ports: Ports) {
  let noticeCursor: string | undefined;

  async function postNotice(bindingId: string, deliveryKey: string, signal: AbortSignal) {
    const authorize = async () => {
      const route = await ports.inbox.noticeRoute(bindingId);
      if (!route || route.deliveryKey !== deliveryKey) {
        return null;
      }
      return { ...route, ffWorkspaceId: route.workspaceLink.workspaceId };
    };
    const binding = await authorize();
    if (binding) {
      await ports.postFollowupNotice({ binding, deliveryKey, authorize, signal });
    }
  }

  async function postNotices(signal: AbortSignal) {
    const page = await ports.inbox.dueNotices(new Date(), noticeCursor);
    for (const candidate of page.candidates) {
      if (signal.aborted) {
        return;
      }
      try {
        await postNotice(candidate.id, candidate.deliveryKey, signal);
      } catch (error) {
        logger.warn('Slack forwarding notice reconciliation failed', {
          bindingId: candidate.id,
          reason: error instanceof ApplicationError ? error.code : 'NOTICE_RECONCILIATION_FAILED',
        });
      }
    }
    noticeCursor = page.nextCursor ?? undefined;
  }

  return {
    async persistThreadReply(event: SlackThreadReplyEvent) {
      const { payload } = event;
      const { registered, candidates } = await ports.inbox.routes({
        connectionId: event.connectionId,
        workspaceId: payload.workspaceId,
        appId: payload.appId,
        channelId: payload.channelId,
        threadRootTs: payload.threadTs,
      });
      if (!registered) {
        return false;
      }
      const sessions = new Map(candidates.map((route) => [route.sessionId, route]));
      const selection = sessions.size === 1 ? (sessions.values().next().value ?? null) : null;
      const reason = selection
        ? null
        : sessions.size > 1
          ? 'SLACK_FOLLOWUP_AMBIGUOUS'
          : 'SLACK_FOLLOWUP_NO_WORKSPACE';
      const result = await ports.inbox.admit({
        event,
        candidates,
        selection,
        reason,
        now: new Date(),
      });
      return result.handled;
    },
    postNotices,
  };
}
