import { z } from 'zod';
import { agentProposalSchema, agentSpecificationSchema } from './agent-proposal';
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

export const cosListAutomationSourcesInputSchema = z.strictObject({
  projectId: z.string().min(1).describe('The project the automation would belong to.'),
  connectionId: z.string().min(1).optional().describe('A Slack connection, to list its channels.'),
  cursor: z.string().max(1000).optional().describe('The nextCursor of the previous page.'),
});
export const cosListAutomationSourcesResultSchema = z.record(z.string(), z.unknown());

export const cosProposeAutomationInputSchema = z
  .strictObject({
    projectId: z.string().min(1).describe('The project the automation would belong to.'),
    specification: agentSpecificationSchema,
    proposalId: z.string().min(1).optional(),
    revision: z.number().int().positive().optional(),
  })
  .refine((input) => Boolean(input.proposalId) === (input.revision !== undefined), {
    message: 'Provide both proposalId and revision when updating a proposal.',
  });
export const cosProposeAutomationResultSchema = agentProposalSchema.extend({
  type: z.literal('automation_proposal'),
  proposalId: z.string().min(1),
});
