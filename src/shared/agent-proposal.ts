import { z } from 'zod';
import { collectionFor } from './agent-collection';
import {
  agentDefinitionInputSchema,
  agentTriggerInputSchema,
  SLACK_REACTION_DEFAULT_INSTRUCTIONS,
  type AgentTriggerInput,
} from './schemas/agent-definition.schema';

function validateReactionRules(
  specification: {
    triggers: AgentTriggerInput[];
    instructions: string;
    slackReactionSettings?: unknown;
  },
  ctx: z.RefinementCtx
) {
  const reactions = specification.triggers.filter((trigger) => trigger.type === 'SLACK_REACTION');
  const first = reactions[0];
  if (!first) {
    if (!specification.instructions || specification.slackReactionSettings) {
      ctx.addIssue({
        code: 'custom',
        message: 'Instructions are required and Slack reaction settings require reaction rules.',
      });
    }
    return;
  }
  if (
    reactions.length !== specification.triggers.length ||
    reactions.some(
      (reaction) =>
        reaction.connectionId !== first.connectionId ||
        reaction.config.channelIds[0] !== first.config.channelIds[0]
    )
  ) {
    ctx.addIssue({ code: 'custom', message: 'Reaction rules must use the same Slack channel.' });
  }
  if (new Set(reactions.map((reaction) => reaction.config.emoji)).size !== reactions.length) {
    ctx.addIssue({ code: 'custom', message: 'Each Slack reaction rule needs a different emoji.' });
  }
  if (reactions.some((trigger) => trigger.filterInstructions !== null)) {
    ctx.addIssue({ code: 'custom', message: 'Slack reaction rules do not use semantic filters.' });
  }
}

export function createAgentSpecificationSchema(idLimit: number) {
  const paused = {
    isEnabled: z.literal(false).default(false),
    id: z
      .string()
      .min(1)
      .max(idLimit)
      .optional()
      .describe(
        'Stable event ID returned by proposals. Preserve it when editing or reordering existing events; omit it only for new events.'
      ),
  };
  const authoringTriggerSchema = z.discriminatedUnion('type', [
    agentTriggerInputSchema.options[0].extend(paused),
    agentTriggerInputSchema.options[1].extend(paused),
    agentTriggerInputSchema.options[2].extend(paused),
    agentTriggerInputSchema.options[3].extend(paused),
  ]);

  return agentDefinitionInputSchema
    .omit({ isEnabled: true })
    .extend({
      name: z.string().trim().min(1).max(200),
      instructions: z.string().trim().max(50_000).default(''),
      triggers: z.array(authoringTriggerSchema).min(1).max(20),
    })
    .superRefine((specification, ctx) => {
      const ids = specification.triggers.flatMap((trigger) => (trigger.id ? [trigger.id] : []));
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: 'custom', message: 'Each event needs a unique stable ID.' });
      }
      validateReactionRules(specification, ctx);
      if (specification.triggers.length > 1 && specification.triggers.some(collectionFor)) {
        ctx.addIssue({
          code: 'custom',
          path: ['triggers'],
          message: 'Grouped Slack messages require exactly one trigger in the automation.',
        });
      }
      if (
        specification.triggers.some(
          (trigger) =>
            (trigger.type === 'SLACK_MESSAGE' && trigger.config.senderIds) ||
            (trigger.type === 'GITHUB_ISSUE' && trigger.config.creatorIds)
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          message:
            'Actor-specific restrictions require actor discovery, which is not available yet. Use channels, repositories, labels, and semantic filters.',
        });
      }
    })
    .overwrite((specification) => ({
      ...specification,
      instructions: specification.instructions || SLACK_REACTION_DEFAULT_INSTRUCTIONS,
    }));
}
export const agentSpecificationSchema = createAgentSpecificationSchema(128);

export const proposeAgentInputSchema = z
  .strictObject({
    workspaceId: z.string().min(1),
    proposalId: z.string().min(1).optional(),
    revision: z.number().int().positive().optional(),
    specification: agentSpecificationSchema,
  })
  .refine((input) => Boolean(input.proposalId) === (input.revision !== undefined), {
    message: 'Provide both proposalId and revision when updating a proposal.',
  });

export const agentProposalReferenceSchema = z.strictObject({
  // Accept the old discriminator when rendering persisted chat history.
  type: z.enum(['automation_proposal', 'agent_proposal']),
  workspaceId: z.string().min(1),
  proposalId: z.string().min(1),
  revision: z.number().int().positive().optional(),
});

export const agentProposalSchema = z.strictObject({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  revision: z.number().int().positive(),
  specification: agentSpecificationSchema,
  sourceNames: z.record(z.string(), z.string()),
  agentDefinitionId: z.string().nullable(),
  /** The project a Chief of Staff proposal is for; null means the authoring workspace's own project. */
  targetProject: z
    .strictObject({ id: z.string().min(1), name: z.string(), slug: z.string() })
    .nullable()
    .default(null),
});

export const createAgentFromProposalSchema = z.strictObject({
  workspaceId: z.string().min(1),
  proposalId: z.string().min(1),
  revision: z.number().int().positive(),
  specification: agentSpecificationSchema,
});

export type AgentSpecification = z.infer<typeof agentSpecificationSchema>;
export type AgentProposal = z.infer<typeof agentProposalSchema>;
export type AgentProposalReference = z.infer<typeof agentProposalReferenceSchema>;
