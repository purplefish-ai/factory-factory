import { z } from 'zod';
import { sessionLaunchSettingsSchema } from '@/shared/session-launch';
import { AttachmentSchema } from '@/shared/websocket';
import { SessionProvider } from '@prisma-gen/client';

const workspaceFields = {
  projectId: z.string(),
  description: z.string().optional(),
  ratchetEnabled: z.boolean().optional(),
};

const launchFields = {
  initialPrompt: z.string().optional(),
  startupModePreset: z.enum(['non_interactive', 'plan']).optional(),
  provider: z.nativeEnum(SessionProvider).optional(),
};

const issueFields = {
  ...workspaceFields,
  ...launchFields,
  name: z.string().optional(),
  issueUrl: z.string(),
};

/** Only interactive sources are accepted by workspace.create. */
export const workspaceCreationSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('MANUAL'),
    ...workspaceFields,
    ...launchFields,
    name: z.string().min(1),
    nameIsGenerated: z.boolean().optional(),
    branchName: z.string().optional(),
    initialAttachments: z.array(AttachmentSchema).optional(),
    model: z.string().trim().min(1).optional(),
    codexAccountId: z.string().trim().min(1).optional(),
    claudeAccountId: z.string().trim().min(1).optional(),
    ...sessionLaunchSettingsSchema.shape,
  }),
  z.object({
    type: z.literal('RESUME_BRANCH'),
    ...workspaceFields,
    branchName: z.string().min(1),
    name: z.string().optional(),
  }),
  z.object({
    type: z.literal('GITHUB_ISSUE'),
    ...issueFields,
    issueNumber: z.number(),
  }),
  z.object({
    type: z.literal('LINEAR_ISSUE'),
    ...issueFields,
    issueId: z.string(),
    issueIdentifier: z.string(),
  }),
]);

export type InteractiveWorkspaceSource = z.infer<typeof workspaceCreationSourceSchema>;
