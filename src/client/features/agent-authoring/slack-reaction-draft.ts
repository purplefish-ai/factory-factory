import { z } from 'zod';

// A draft accepts empty text while a user edits it. The shared specification
// schema validates the finished configuration before it is sent to the server.
const reactionDraftSchema = z.looseObject({
  type: z.literal('SLACK_REACTION'),
  connectionId: z.string(),
  config: z.looseObject({
    version: z.literal(1),
    channelIds: z.tuple([z.string()]),
    emoji: z.string(),
    promptTemplate: z.string(),
    reactorIds: z.array(z.string()).optional(),
    includeThread: z.boolean().default(true),
    replyPolicy: z.enum(['INHERIT', 'READ_ONLY', 'THREAD']).default('INHERIT'),
  }),
});

type ReactionDraft = z.infer<typeof reactionDraftSchema>;

export function readSlackReactionDraft(event: string): ReactionDraft | undefined {
  try {
    const parsed = reactionDraftSchema.safeParse(JSON.parse(event));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function firstSlackReaction(triggers: readonly { event: string }[]) {
  for (const trigger of triggers) {
    const reaction = readSlackReactionDraft(trigger.event);
    if (reaction) {
      return reaction;
    }
  }
  return undefined;
}

export function moveSlackReactionRules<T extends { event: string }>(
  triggers: readonly T[],
  connectionId: string,
  channelId: string
) {
  return triggers.map((trigger) => {
    const reaction = readSlackReactionDraft(trigger.event);
    return reaction
      ? {
          ...trigger,
          event: JSON.stringify({
            ...reaction,
            connectionId,
            config: { ...reaction.config, channelIds: [channelId] },
          }),
        }
      : trigger;
  });
}

export function newSlackReactionRule(source: ReactionDraft) {
  return {
    key: crypto.randomUUID(),
    description: '',
    filterInstructions: '',
    event: JSON.stringify({
      type: source.type,
      connectionId: source.connectionId,
      config: {
        version: 1,
        channelIds: source.config.channelIds,
        emoji: '',
        promptTemplate: '',
        includeThread: true,
        replyPolicy: 'INHERIT',
      },
    }),
  };
}

export function eventFieldsFromDraft(event: string) {
  const fields = z.record(z.string(), z.unknown()).parse(JSON.parse(event));
  const reaction = reactionDraftSchema.safeParse(fields);
  if (!reaction.success) {
    return fields;
  }
  const { reactorIds, emoji, channelIds, ...config } = reaction.data.config;
  const ids = [...new Set(reactorIds?.map((id) => id.trim()).filter(Boolean))];
  return {
    ...fields,
    connectionId: reaction.data.connectionId.trim(),
    config: {
      ...config,
      channelIds: [channelIds[0].trim()],
      emoji: emoji.trim().replace(/^:(.+):$/, '$1'),
      ...(ids.length > 0 ? { reactorIds: ids } : {}),
    },
  };
}
