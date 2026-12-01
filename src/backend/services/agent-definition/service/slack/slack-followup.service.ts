import { slackFollowupAccessor } from '@/backend/services/agent-definition/resources/slack/slack-followup.accessor';
import type { SlackFollowupOriginMatcher } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

export type { SlackFollowupRoute } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

/** Composes launch-origin checks with inbox operations on the same database transaction. */
export function createSlackFollowupInbox(matchesLiveOrigin: SlackFollowupOriginMatcher) {
  return {
    routes: (address: Parameters<typeof slackFollowupAccessor.routes>[1]) =>
      slackFollowupAccessor.routes(matchesLiveOrigin, address),
    admit: (input: Parameters<typeof slackFollowupAccessor.admit>[1]) =>
      slackFollowupAccessor.admit(matchesLiveOrigin, input),
    maintain: (now: Date) => slackFollowupAccessor.maintain(now),
    claimNext: (now: Date) => slackFollowupAccessor.claimNext(now),
    authorize: (item: Parameters<typeof slackFollowupAccessor.authorize>[1]) =>
      slackFollowupAccessor.authorize(matchesLiveOrigin, item),
    renew: (...args: Parameters<typeof slackFollowupAccessor.renew>) =>
      slackFollowupAccessor.renew(...args),
    settle: (...args: Parameters<typeof slackFollowupAccessor.settle>) =>
      slackFollowupAccessor.settle(...args),
    dueNotices: (now: Date, after?: string) =>
      slackFollowupAccessor.dueNotices(matchesLiveOrigin, now, after),
    noticeRoute: (bindingId: string) =>
      slackFollowupAccessor.noticeRoute(matchesLiveOrigin, bindingId),
    recentReasons: () => slackFollowupAccessor.recentReasons(),
  };
}

export type SlackFollowupInbox = ReturnType<typeof createSlackFollowupInbox>;
