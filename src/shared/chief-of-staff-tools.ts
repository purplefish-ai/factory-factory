import { z } from 'zod';
import { isWindowBound } from './activity-time';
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

// ---------------------------------------------------------------------------
// Activity tools (read the activity ledger; see docs/design/chief-of-staff-project.md 4.5, 4.6)
// ---------------------------------------------------------------------------

export const activityMaxWindowDays = 92;
export const activitySummaryMaxWorkspaces = 50;
export const activityExcerptChars = 160;

const windowBoundSchema = z
  .string()
  .min(8)
  .max(40)
  .refine(
    isWindowBound,
    'Use a local date such as 2026-12-14, or an ISO timestamp with Z or an offset such as 2026-12-14T09:00:00Z.'
  );

const sinceDescription =
  'Start of the window, inclusive: a local date (YYYY-MM-DD, midnight in the user time zone) or an ISO timestamp with Z or an offset.';
const untilDescription =
  'End of the window, exclusive: a local date (YYYY-MM-DD, midnight in the user time zone) or an ISO timestamp with Z or an offset.';

export const activitySummaryInputSchema = z.strictObject({
  since: windowBoundSchema.describe(sinceDescription),
  until: windowBoundSchema.describe(untilDescription),
  projectId: z.string().min(1).optional().describe('Only this project.'),
});

const countsByOriginSchema = z.record(z.string(), z.number());

const activityDayFactsSchema = z.object({
  workspacesCreated: z.number(),
  workspacesFinished: z.number(),
  workspacesArchived: z.number(),
  humanPrompts: z.number(),
  otherPrompts: countsByOriginSchema,
  turns: z.object({
    total: z.number(),
    byOutcome: z.record(z.string(), z.number()),
  }),
  prsOnNewWorkspaces: z.number(),
  prsMerged: z.number(),
  /** Estimated, from gaps between HUMAN prompts; see `method`. */
  estimatedActiveMinutes: z.number(),
});

export const activitySummaryResultSchema = z.object({
  timeZone: z.string(),
  window: z.object({ since: z.string(), until: z.string() }),
  /** States how the estimates were made. Always shown with the numbers. */
  method: z.string(),
  days: z.array(
    activityDayFactsSchema.extend({
      date: z.string(),
      projects: z.array(
        z.object({
          projectId: z.string(),
          projectName: z.string().nullable(),
          humanPrompts: z.number(),
          estimatedActiveMinutes: z.number(),
        })
      ),
    })
  ),
  totals: activityDayFactsSchema,
  workspaces: z.array(
    z.object({
      workspaceId: z.string(),
      /** Null when the workspace was deleted without a snapshot. */
      name: z.string().nullable(),
      projectId: z.string(),
      projectName: z.string().nullable(),
      humanPromptsInWindow: z.number(),
      firstHumanPromptExcerpt: z.string().nullable(),
    })
  ),
  workspacesOmitted: z.number(),
  /** Set when a row limit cut the data, so the numbers undercount. */
  truncated: z.boolean(),
});
export type ActivitySummaryResult = z.infer<typeof activitySummaryResultSchema>;

export const searchActivityInputSchema = z.strictObject({
  query: z.string().trim().min(2).max(200).describe('Text to look for, case-insensitive.'),
  since: windowBoundSchema.optional().describe(sinceDescription),
  until: windowBoundSchema.optional().describe(untilDescription),
  projectId: z.string().min(1).optional().describe('Only this project.'),
  cursor: z.string().min(1).optional().describe('The nextCursor returned by the previous page.'),
  limit: z.number().int().min(1).max(50).default(20),
});

export const searchActivityResultSchema = z.object({
  items: z.array(
    z.object({
      kind: z.enum(['PROMPT', 'WORKSPACE_NAME']),
      /** The prompt id; null for a workspace-name match. */
      promptId: z.string().nullable(),
      workspaceId: z.string(),
      workspaceName: z.string().nullable(),
      projectId: z.string(),
      projectName: z.string().nullable(),
      at: z.string(),
      excerpt: z.string(),
    })
  ),
  nextCursor: z.string().nullable(),
  /** The start of the searched window, which is 92 days back when none was given. */
  searchedSince: z.string(),
  note: z.string(),
});

export const findPatternsInputSchema = z.strictObject({
  since: windowBoundSchema.describe(sinceDescription),
  until: windowBoundSchema.describe(untilDescription),
  minOccurrences: z.number().int().min(2).max(50).default(3),
  limit: z.number().int().min(1).max(50).default(20),
});

const exampleSchema = z.object({
  promptId: z.string().nullable(),
  workspaceId: z.string(),
  at: z.string(),
});

export const findPatternsResultSchema = z.object({
  timeZone: z.string(),
  window: z.object({ since: z.string(), until: z.string() }),
  /** Thresholds, the cost formula and the time estimate, stated for the reader. */
  method: z.string(),
  promptsAnalysed: z.number(),
  turnsAnalysed: z.number(),
  /** Set when a row limit cut the data, so counts undercount. */
  truncated: z.boolean(),
  patterns: z.array(
    z.object({
      kind: z.enum(['PROMPT_CLUSTER', 'COMMAND_SEQUENCE', 'INTERVENTION']),
      /** Stable for the same data: a hash of the cluster's first member or its sequence. */
      key: z.string(),
      /** A short excerpt of the first prompt, the command sequence, or the intervention. */
      label: z.string(),
      cost: z.object({
        occurrences: z.number(),
        workspaces: z.number(),
        turns: z.number(),
        estimatedMinutes: z.number(),
        interventions: z.number(),
        failedOrInterruptedTurns: z.number(),
        score: z.number(),
      }),
      examples: z.array(exampleSchema),
    })
  ),
});

export const readWorkspaceActivityInputSchema = z.strictObject({
  workspaceId: z.string().min(1),
  cursor: z.string().min(1).optional().describe('The nextCursor returned by the previous page.'),
  limit: z.number().int().min(1).max(20).default(10),
});

export const readWorkspaceActivityResultSchema = z.object({
  workspaceId: z.string(),
  /** First page only; null when no snapshot exists yet (the workspace is live and unarchived). */
  facts: z
    .object({
      name: z.string(),
      projectId: z.string(),
      projectName: z.string(),
      creationSource: z.string(),
      createdAt: z.string(),
      archivedAt: z.string().nullable(),
      prFacts: z.array(z.object({ url: z.string(), state: z.string() })),
    })
    .nullable(),
  /** First page only. Counts of prompts the user did not write, by origin. */
  otherPromptCounts: countsByOriginSchema.nullable(),
  items: z.array(
    z.discriminatedUnion('type', [
      z.object({
        type: z.literal('PROMPT'),
        promptId: z.string(),
        at: z.string(),
        text: z.string(),
        reconstructed: z.boolean(),
      }),
      z.object({
        type: z.literal('TURN'),
        at: z.string(),
        endedAt: z.string().nullable(),
        outcome: z.string().nullable(),
        promptIds: z.array(z.string()),
        commandSignatures: z.array(z.string()),
        interventions: z.array(z.object({ kind: z.string(), sig: z.string() })),
      }),
    ])
  ),
  nextCursor: z.string().nullable(),
});
export type ReadWorkspaceActivityResult = z.infer<typeof readWorkspaceActivityResultSchema>;
