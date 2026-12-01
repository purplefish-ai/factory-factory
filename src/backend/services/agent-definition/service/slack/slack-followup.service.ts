import { slackFollowupAccessor } from '@/backend/services/agent-definition/resources/slack/slack-followup.accessor';

export type { SlackFollowupItem } from '@/backend/services/agent-definition/resources/slack/slack-followup.accessor';
export type { SlackFollowupRoute } from '@/backend/services/agent-definition/resources/slack/slack-thread-binding.accessor';

export const slackFollowupInbox = {
  routes: (...args: Parameters<typeof slackFollowupAccessor.routes>) =>
    slackFollowupAccessor.routes(...args),
  admit: (...args: Parameters<typeof slackFollowupAccessor.admit>) =>
    slackFollowupAccessor.admit(...args),
  maintain: (now: Date) => slackFollowupAccessor.maintain(now),
  claimNext: (now: Date) => slackFollowupAccessor.claimNext(now),
  authorize: (...args: Parameters<typeof slackFollowupAccessor.authorize>) =>
    slackFollowupAccessor.authorize(...args),
  renew: (...args: Parameters<typeof slackFollowupAccessor.renew>) =>
    slackFollowupAccessor.renew(...args),
  settle: (...args: Parameters<typeof slackFollowupAccessor.settle>) =>
    slackFollowupAccessor.settle(...args),
  dueNotices: (now: Date, after?: string) => slackFollowupAccessor.dueNotices(now, after),
  noticeRoute: (bindingId: string) => slackFollowupAccessor.noticeRoute(bindingId),
  recentReasons: () => slackFollowupAccessor.recentReasons(),
};
