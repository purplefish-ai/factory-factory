/**
 * Zod schemas for validating incoming chat WebSocket messages.
 * Provides type-safe parsing with runtime validation.
 */

import { z } from 'zod';
import { CachedMetadataOfferSchema } from '@/shared/acp-protocol/protocol/cached-metadata';
import { ChatImageRefSchema } from '@/shared/chat-image-ref';

// ============================================================================
// Attachment Schema
// ============================================================================

export const AttachmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number(),
  data: z.string(),
  contentType: z.enum(['image', 'text']).optional(),
});

/**
 * An attachment as the server sends it: an image may arrive as a reference
 * with empty `data`. Clients never send references; `AttachmentSchema` strips
 * one and the empty data is then rejected.
 */
export const OutboundAttachmentSchema = AttachmentSchema.extend({
  ref: ChatImageRefSchema.optional(),
});

// ============================================================================
// Chat Settings Schema
// ============================================================================

export const ChatSettingsSchema = z.object({
  selectedModel: z.string().nullable(),
  reasoningEffort: z.string().nullable(),
  thinkingEnabled: z.boolean(),
  planModeEnabled: z.boolean(),
});

// ============================================================================
// Chat Message Schema (Discriminated Union)
// ============================================================================

export const PROMPT_CAPABILITY = 'durable-human-prompts-v1';
const humanMessageId = z
  .string()
  .min(1)
  .refine((id) => !id.startsWith('pr-event-') && !id.startsWith('initial-'), 'Reserved message id');

export const ChatMessageSchema = z.discriminatedUnion('type', [
  // Start a session
  z.object({
    type: z.literal('start'),
    thinkingEnabled: z.boolean().optional(),
    planModeEnabled: z.boolean().optional(),
    selectedModel: z.string().nullable().optional(),
    reasoningEffort: z.string().nullable().optional(),
    model: z.string().optional(),
  }),

  // User input (direct message, not queued)
  z.object({
    type: z.literal('user_input'),
    text: z.string().optional(),
    content: z.union([z.string(), z.array(z.unknown())]).optional(),
  }),

  // Queue a message for sending
  z.object({
    type: z.literal('queue_message'),
    source: z.never().optional(),
    id: humanMessageId,
    replaces: humanMessageId.optional(),
    generation: z.string().min(1).optional(),
    capability: z.literal(PROMPT_CAPABILITY).optional(),
    text: z.string().optional(),
    attachments: z.array(AttachmentSchema).optional(),
    settings: ChatSettingsSchema.optional(),
    /** Set by voice mode so the dispatched prompt gets a brevity instruction appended. */
    voiceMode: z.boolean().optional(),
  }),

  // Explicitly inject a queued message into the active provider turn.
  z.object({
    type: z.literal('steer_queued_message'),
    messageId: z.string().min(1),
    requestId: z.string().min(1).optional(),
  }),

  // Remove a queued message
  z.object({
    type: z.literal('remove_queued_message'),
    messageId: z.string().min(1),
  }),

  // Stop the session
  z.object({ type: z.literal('stop') }),

  // Load session data
  z.object({
    type: z.literal('load_session'),
    capability: z.literal(PROMPT_CAPABILITY).optional(),
    loadRequestId: z.string().min(1).max(128).optional(),
    /** Metadata deltas the client holds; matching ones come back as acknowledgements. */
    cachedMetadata: CachedMetadataOfferSchema.optional(),
  }),

  // Respond to a permission request
  z.object({
    type: z.literal('permission_response'),
    requestId: z.string().min(1),
    /** ACP permission option ID selected by the user */
    optionId: z.string().min(1),
    /** Structured answers for AskUserQuestion-style prompts (question-id keyed). */
    answers: z.record(z.string(), z.array(z.string().min(1))).optional(),
  }),

  // Set the model
  z.object({
    type: z.literal('set_model'),
    requestId: z.string().min(1).optional(),
    model: z.string().optional(),
    reasoningEffort: z.string().nullable().optional(),
  }),

  // Set thinking budget (max thinking tokens)
  z.object({
    type: z.literal('set_thinking_budget'),
    max_tokens: z.number().nullable(),
  }),

  // Resume dispatching queued messages after a manual pause.
  z.object({
    type: z.literal('resume_queued_messages'),
  }),

  // Set an ACP config option (model, mode, thought level, etc.)
  z.object({
    type: z.literal('set_config_option'),
    requestId: z.string().min(1).optional(),
    configId: z.string().min(1),
    value: z.string().min(1),
  }),
]);

// ============================================================================
// Exported Types
// ============================================================================

export type ChatMessageInput = z.infer<typeof ChatMessageSchema>;

// Narrow types for specific message types
export type StartMessageInput = Extract<ChatMessageInput, { type: 'start' }>;
export type UserInputMessage = Extract<ChatMessageInput, { type: 'user_input' }>;
export type QueueMessageInput = Extract<ChatMessageInput, { type: 'queue_message' }>;
export type RemoveQueuedMessageInput = Extract<ChatMessageInput, { type: 'remove_queued_message' }>;
export type StopMessage = Extract<ChatMessageInput, { type: 'stop' }>;
export type LoadSessionMessage = Extract<ChatMessageInput, { type: 'load_session' }>;
export type PermissionResponseMessage = Extract<ChatMessageInput, { type: 'permission_response' }>;
export type SetModelMessage = Extract<ChatMessageInput, { type: 'set_model' }>;
export type SetThinkingBudgetMessage = Extract<ChatMessageInput, { type: 'set_thinking_budget' }>;
export type ResumeQueuedMessagesInput = Extract<
  ChatMessageInput,
  { type: 'resume_queued_messages' }
>;
export type SetConfigOptionMessage = Extract<ChatMessageInput, { type: 'set_config_option' }>;
