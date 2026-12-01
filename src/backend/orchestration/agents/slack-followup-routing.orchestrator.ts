import type {
  slackDeliveryService,
  slackFollowupInbox,
  SlackFollowupItem,
  SlackFollowupRoute,
  SlackThreadReplyEvent,
} from '@/backend/services/agent-definition';
import type { createSlackThreadBindingReader } from './slack-thread.orchestrator';

type Ports = {
  inbox: Pick<
    typeof slackFollowupInbox,
    'routes' | 'admit' | 'authorize' | 'dueNotices' | 'noticeRoute'
  >;
  readCurrent: ReturnType<typeof createSlackThreadBindingReader>['readCurrent'];
  postFollowupNotice: typeof slackDeliveryService.postFollowupNotice;
};

export function createSlackFollowupRouting(ports: Ports) {
  let noticeCursor: string | undefined;
  async function liveRoutes(candidates: SlackFollowupRoute[]) {
    const live = new Map<string, SlackFollowupRoute>();
    for (const candidate of candidates) {
      const current = await ports.readCurrent(candidate.sessionId);
      if (current?.id === candidate.id) {
        live.set(candidate.sessionId, candidate);
        if (live.size > 1) {
          break;
        }
      }
    }
    return [...live.values()];
  }

  async function postNotices(signal: AbortSignal) {
    const page = await ports.inbox.dueNotices(new Date(), noticeCursor);
    noticeCursor = page.nextCursor ?? undefined;
    for (const candidate of page.candidates) {
      if (signal.aborted) {
        return;
      }
      const authorize = async () => {
        const route = await ports.inbox.noticeRoute(candidate.id);
        if (!route || route.deliveryKey !== candidate.deliveryKey) {
          return null;
        }
        const { candidates } = await ports.inbox.routes(route);
        const live = await liveRoutes(candidates);
        if (live.length !== 1 || live[0]?.id !== route.id) {
          return null;
        }
        const current = await ports.readCurrent(route.sessionId);
        return current?.id === route.id ? current : null;
      };
      const binding = await authorize();
      if (binding) {
        await ports.postFollowupNotice({
          binding,
          deliveryKey: candidate.deliveryKey,
          authorize,
          signal,
        });
      }
    }
  }

  return {
    async authorizeReply(item: SlackFollowupItem) {
      const { candidates } = await ports.inbox.routes(item);
      const live = await liveRoutes(candidates);
      if (live.length !== 1 || live[0]?.id !== item.bindingId) {
        return null;
      }
      return ports.inbox.authorize(item);
    },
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
      const live = await liveRoutes(candidates);
      const selection = live.length === 1 ? (live[0] ?? null) : null;
      const reason = selection
        ? null
        : live.length > 1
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
