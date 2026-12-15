/**
 * Shared helpers for parent/child workspace notification delivery.
 *
 * Notifications are persisted first (WorkspaceNotification row), then delivered
 * live when an active session exists. The queued-message id prefix lets the chat
 * dispatcher mark the row delivered after a successful send, and the transcript
 * marker lets session startup dedup a message that was already delivered live.
 */

export const WORKSPACE_NOTIFICATION_MESSAGE_ID_PREFIX = 'workspace-notification-';

export const WORKSPACE_MAIL_WAKE_PREFIX = 'workspace-mail-wake-';

/** Restored provider history can replace the original id but retain the delivery receipt. */
export function isWorkspaceNotification(message: { id: string; text?: string | null }) {
  return (
    message.id?.startsWith(WORKSPACE_NOTIFICATION_MESSAGE_ID_PREFIX) ||
    message.id?.startsWith(WORKSPACE_MAIL_WAKE_PREFIX) ||
    /<!-- (?:factory-factory-workspace-notification:|workspace-mail-wake-)[^\n]+ -->\s*$/u.test(
      message.text ?? ''
    )
  );
}

/** Mirrors the Prisma NotificationDirection enum. */
export type WorkspaceNotificationDirection = 'CHILD_TO_PARENT' | 'PARENT_TO_CHILD';

export function workspaceNotificationMessageId(notificationId: string): string {
  return `${WORKSPACE_NOTIFICATION_MESSAGE_ID_PREFIX}${notificationId}`;
}

/**
 * Build the exact user-message text enqueued for a workspace notification.
 * Live delivery and startup redelivery must produce identical text so the
 * transcript content match can detect an already-delivered notification.
 */
export function buildWorkspaceNotificationMessageText(notification: {
  id: string;
  direction: WorkspaceNotificationDirection;
  sourceWorkspaceName: string;
  message: string;
}): string {
  const label =
    notification.direction === 'PARENT_TO_CHILD'
      ? `[Message from parent workspace "${notification.sourceWorkspaceName}"]`
      : `[Message from child workspace "${notification.sourceWorkspaceName}"]`;
  return `${label}: ${notification.message}\n\n<!-- factory-factory-workspace-notification:${notification.id} -->`;
}
