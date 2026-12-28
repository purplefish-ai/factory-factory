import { workspaceNotificationAccessor as mail } from '@/backend/services/workspace/resources/workspace-notification.accessor';
import type {
  AckMailInput,
  UnreadMailCountsInput,
  ListMailInput,
  ReadMailInput,
  WorkspaceMailSendMetadata,
  WorkspaceMailWakeClaim,
} from '@/shared/workspace-mail';

type NotificationInput = WorkspaceMailSendMetadata & {
  workspaceId: string;
  sourceWorkspaceId: string;
  sourceWorkspaceName: string;
  sourceProjectName: string;
  message: string;
};

export const workspaceNotificationService = {
  unreadCountsForProject: (input: UnreadMailCountsInput) => mail.unreadCountsForProject(input),
  listMail: (input: ListMailInput) => mail.listMail(input),
  readMail: (input: ReadMailInput) => mail.readMail(input),
  ackMail: (input: AckMailInput) => mail.ackMail(input),
  bindAttempt: (...args: Parameters<typeof mail.bindAttempt>) => mail.bindAttempt(...args),
  claimWake: (input: { workspaceId: string }) => mail.claimWake(input),
  settleWake: (input: WorkspaceMailWakeClaim) => mail.settleWake(input),
  releaseWake: (input: WorkspaceMailWakeClaim) => mail.releaseWake(input),
  quarantineWake: (input: WorkspaceMailWakeClaim) => mail.quarantineWake(input),
  disarmWake: (input: WorkspaceMailWakeClaim) => mail.disarmWake(input),
  retryWake: (input: { workspaceId: string }) => mail.retryWake(input),
  rearmStaleWake: (input: { workspaceId: string }) => mail.rearmStaleWake(input),
  nextWakeRetryAt: (input: { workspaceId: string }) => mail.nextWakeRetryAt(input),
  findForDelivery: (id: string) => mail.findById(id),
  markDelivered: (ids: string[]) => mail.markDelivered(ids),
  countPending: (workspaceId: string) => mail.countPending(workspaceId),

  notifyParent(data: NotificationInput) {
    return mail.create(data);
  },
  notifyChild(data: NotificationInput) {
    return mail.create({ ...data, direction: 'PARENT_TO_CHILD' });
  },
  async listPendingForDelivery(workspaceId: string) {
    const notifications = await mail.findPending(workspaceId);
    return [...notifications].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  },
};
