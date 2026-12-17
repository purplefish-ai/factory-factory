import { z } from 'zod';
import { AttachmentSchema, ChatSettingsSchema } from '@/shared/websocket/chat-message.schema';

export const promptRecoveryProfile = 'base-json-prompts-1';
const key = z.string().min(1);
const optional = z.string().nullable();
const binding = z.object({
  provider: z.enum(['CLAUDE', 'CODEX']),
  providerSessionId: optional,
  claudeAccountId: optional,
  codexAccountId: optional,
});
const jsonObject = z.record(z.string(), z.json());
const submission = z.strictObject({
  messageId: key,
  acceptedAt: z.iso.datetime(),
  fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  submitted: z.strictObject({
    text: z.string(),
    attachments: z.array(AttachmentSchema),
    voiceMode: z.boolean(),
    settings: ChatSettingsSchema,
  }),
  desired: ChatSettingsSchema,
  binding,
  revision: z.number().int(),
  position: z.number().int(),
  retryAt: z.iso.datetime().nullable(),
  replaces: optional,
  groupId: optional,
  disposition: z.enum(['queued', 'claimed', 'settled', 'cancelled', 'closed', 'rejected']),
  attemptId: optional,
});
const attempt = z.strictObject({
  id: key,
  createdAt: z.iso.datetime(),
  members: z.array(jsonObject),
  mode: z.enum(['turn', 'steering']),
  settings: jsonObject,
  digest: key,
  binding: jsonObject,
  evidence: optional,
  outcome: z.enum(['unknown', 'unsent', 'received']),
  decision: optional,
  revision: z.number().int(),
});
export const promptRecoverySchema = z.strictObject({
  version: z.literal(1),
  sessions: z.array(
    z.strictObject({
      sessionId: key,
      revision: z.number().int(),
      hold: optional,
      submissions: z.array(submission),
      attempts: z.array(attempt),
    })
  ),
});
export type PromptRecovery = z.infer<typeof promptRecoverySchema>;
