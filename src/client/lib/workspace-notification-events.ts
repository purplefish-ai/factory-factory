import { z } from 'zod';
import { defineBrowserEvent } from './browser-events';

const workspaceNotificationRequestSchema = z.object({
  workspaceId: z.string().min(1),
  workspaceName: z.string().min(1),
  sessionCount: z.number().int().positive(),
  finishedAt: z.iso.datetime(),
});

export type WorkspaceNotificationRequest = z.infer<typeof workspaceNotificationRequestSchema>;

/** The server reported a finished workspace; the notification manager chimes and notifies. */
export const workspaceNotificationEvents = defineBrowserEvent(
  'factoryfactory:workspace-notification-request',
  workspaceNotificationRequestSchema
);

/** Forwards the server's request, whose fields the wire leaves optional; an incomplete one is dropped. */
export function forwardWorkspaceNotificationRequest(
  request: Partial<WorkspaceNotificationRequest>
): void {
  const parsed = workspaceNotificationRequestSchema.safeParse(request);
  if (parsed.success) {
    workspaceNotificationEvents.dispatch(parsed.data);
  }
}
