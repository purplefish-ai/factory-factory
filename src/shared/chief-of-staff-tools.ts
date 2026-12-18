import { z } from 'zod';
import { KanbanColumn, PRState, WorkspaceStatus } from './core/enums';
import { ARCHIVE_MANY_MAX_IDS } from './workspace-archive';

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

export const archiveIdleDaysDefault = 14;

/** Archiving never applies to work from the last day, whatever the model asks. */
export const archiveIdleDaysMin = 1;

const idleDaysSchema = z
  .number()
  .int()
  .min(archiveIdleDaysMin)
  .max(3650)
  .default(archiveIdleDaysDefault)
  .describe('A workspace must have had no activity for at least this many days.');

export const archiveConditionSchema = z.enum([
  'READY',
  'NO_ACTIVE_WORK',
  'PULL_REQUESTS_FINISHED',
  'NO_UNSAVED_WORK',
  'IDLE',
]);

/** One rule condition and what the server saw when it checked. */
const archiveCheckSchema = z.object({
  condition: archiveConditionSchema,
  met: z.boolean(),
  detail: z.string(),
});
export type ArchiveCheck = z.infer<typeof archiveCheckSchema>;

export const archiveCandidateSchema = z.object({
  workspaceId: z.string(),
  name: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  lastActivityAt: z.string().nullable(),
  /** Every condition of the rule, each met. */
  checks: z.array(archiveCheckSchema),
});
export type ArchiveCandidate = z.infer<typeof archiveCandidateSchema>;

export const findArchiveCandidatesInputSchema = z.strictObject({
  projectId: z.string().min(1).optional().describe('Only workspaces in this project.'),
  idleForDays: idleDaysSchema,
  cursor: z.string().min(1).optional().describe('The nextCursor returned by the previous page.'),
  limit: z.number().int().min(1).max(chiefOfStaffListMaxLimit).default(50),
});

export const findArchiveCandidatesResultSchema = z.object({
  items: z.array(archiveCandidateSchema),
  nextCursor: z.string().nullable(),
});

export const proposeArchiveInputSchema = z.strictObject({
  workspaceIds: z
    .array(z.string().min(1))
    .min(1)
    .max(ARCHIVE_MANY_MAX_IDS)
    .describe('Workspaces from cos_find_archive_candidates that the user wants to archive.'),
  idleForDays: idleDaysSchema,
});

/**
 * What the model's proposal tool returns and the chat card renders. Nothing is
 * stored: the click re-checks every workspace, so a card cannot archive more
 * than the rule allows at that moment.
 */
export const archiveProposalSchema = z.object({
  type: z.literal('archive_proposal'),
  idleForDays: z.number().int().min(archiveIdleDaysMin).max(3650),
  items: z.array(archiveCandidateSchema),
  /** Requested workspaces that do not qualify, with the first failed condition. */
  rejected: z.array(z.object({ workspaceId: z.string(), reason: z.string() })),
});
export type ArchiveProposal = z.infer<typeof archiveProposalSchema>;

/** Input of the click-time procedure. Only the card calls it. */
export const confirmArchiveInputSchema = z.object({
  workspaceIds: z.array(z.string().min(1)).min(1).max(ARCHIVE_MANY_MAX_IDS),
  idleForDays: z.number().int().min(archiveIdleDaysMin).max(3650),
});

export const confirmArchiveResultSchema = z.object({
  results: z.array(
    z.discriminatedUnion('outcome', [
      z.object({ workspaceId: z.string(), outcome: z.literal('archived') }),
      z.object({ workspaceId: z.string(), outcome: z.literal('skipped'), reason: z.string() }),
      z.object({ workspaceId: z.string(), outcome: z.literal('failed'), error: z.string() }),
    ])
  ),
});
export type ConfirmArchiveResult = z.infer<typeof confirmArchiveResultSchema>;

/**
 * All the card takes from the model's tool result. Names, projects and
 * evidence come from the server by ID, never from this text.
 */
export const archiveProposalReferenceSchema = z.object({
  idleForDays: z.number().int().min(archiveIdleDaysMin).max(3650),
  workspaceIds: z.array(z.string().min(1)).min(1).max(ARCHIVE_MANY_MAX_IDS),
});
export type ArchiveProposalReference = z.infer<typeof archiveProposalReferenceSchema>;
