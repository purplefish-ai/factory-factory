import { z } from 'zod';
import { KanbanColumn, PRState, WorkspaceStatus } from './core/enums';

export const chiefOfStaffListMaxLimit = 100;

export const listFleetWorkspacesInputSchema = z.strictObject({
  projectId: z.string().min(1).optional().describe('Only workspaces in this project.'),
  idleForDays: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .optional()
    .describe('Only workspaces with no activity for at least this many days.'),
  cursor: z.string().min(1).optional().describe('The nextCursor returned by the previous page.'),
  limit: z.number().int().min(1).max(chiefOfStaffListMaxLimit).default(50),
});

const fleetWorkspaceSchema = z.object({
  workspaceId: z.string(),
  name: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  status: z.enum(WorkspaceStatus),
  /** Null when the board does not show the workspace. */
  boardColumn: z.enum(KanbanColumn).nullable(),
  isWorking: z.boolean(),
  /** A question or approval is waiting for the user. */
  needsUser: z.boolean(),
  parentWorkspaceId: z.string().nullable(),
  createdAt: z.string(),
  lastActivityAt: z.string().nullable(),
  pullRequests: z.array(z.object({ url: z.string(), state: z.enum(PRState) })),
  /** Cached; null when not computed yet. */
  gitStats: z
    .object({
      additions: z.number(),
      deletions: z.number(),
      hasUncommitted: z.boolean(),
    })
    .nullable(),
});
export type FleetWorkspace = z.infer<typeof fleetWorkspaceSchema>;

export const listFleetWorkspacesResultSchema = z.object({
  items: z.array(fleetWorkspaceSchema),
  nextCursor: z.string().nullable(),
});
