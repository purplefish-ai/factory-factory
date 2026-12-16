import { describe, expect, it } from 'vitest';
import { agentSpecificationSchema } from '@/shared/agent-proposal';
import {
  agentDefinitionInputSchema,
  agentRunInputSchema,
  agentTriggerInputSchema,
  slackReactionSettingsSchema,
} from './agent-definition.schema';

describe('agent definitions', () => {
  it('requires an opt-in to forward replies from Slack regardless of agent reply policy', () => {
    expect(
      slackReactionSettingsSchema.parse({ version: 1, defaultReplyPolicy: 'THREAD' })
    ).toMatchObject({ defaultReplyPolicy: 'THREAD', forwardThreadReplies: false });
    expect(
      slackReactionSettingsSchema.parse({ version: 1, forwardThreadReplies: true })
    ).toMatchObject({ defaultReplyPolicy: 'READ_ONLY', forwardThreadReplies: true });
  });

  it.each([
    { version: 1, model: 'sonnet' },
    { version: 1, reasoningEffort: 'high' },
    { version: 1, provider: 'CLAUDE', model: 'gpt-6-sol' },
    { version: 1, provider: 'CODEX', model: 'opus[1m]' },
  ])('rejects ambiguous or incompatible execution settings: %j', (executionConfig) => {
    expect(
      agentDefinitionInputSchema.safeParse({
        name: 'Agent',
        instructions: 'Investigate',
        executionConfig,
      }).success
    ).toBe(false);
  });

  it.each([
    { version: 1, provider: 'CLAUDE', model: 'sonnet' },
    { version: 1, provider: 'CODEX', model: 'gpt-6-sol', reasoningEffort: 'high' },
  ])('accepts provider-specific execution settings: %j', (executionConfig) => {
    expect(
      agentDefinitionInputSchema.safeParse({
        name: 'Agent',
        instructions: 'Investigate',
        executionConfig,
      }).success
    ).toBe(true);
  });
  it('supports an agent without a schedule and defaults to paused', () => {
    expect(
      agentDefinitionInputSchema.parse({ name: 'Investigate', instructions: 'Find bugs' })
    ).toMatchObject({ isEnabled: false });
  });

  it('rejects empty instructions', () => {
    expect(
      agentDefinitionInputSchema.safeParse({ name: 'Investigate', instructions: '  ' }).success
    ).toBe(false);
  });
});

describe('agent triggers', () => {
  const slack = {
    type: 'SLACK_MESSAGE',
    connectionId: 'slack-connection',
    description: 'Watch feedback channels for possible bugs',
    filterInstructions: 'When uncertain, investigate',
    config: { version: 1, channelIds: ['C-feedback', 'C-bugs'] },
  };

  it('retains natural-language intent separately from resolved configuration', () => {
    expect(agentTriggerInputSchema.parse(slack)).toMatchObject(slack);
  });

  const collection = { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 };
  const grouped = { ...slack, config: { ...slack.config, collection } };
  const specification = { name: 'Feedback', instructions: 'Investigate', triggers: [grouped] };

  it('preserves omitted collection through legacy round trips', () => {
    const legacy = agentTriggerInputSchema.parse(
      JSON.parse(JSON.stringify(agentTriggerInputSchema.parse(slack)))
    );
    expect(legacy.config).not.toHaveProperty('collection');
  });

  it.each([
    collection,
    { groupBy: 'SENDER', quietSeconds: 1, maxSeconds: 600 },
    { groupBy: 'CHANNEL', quietSeconds: 600, maxSeconds: 600 },
  ])('retains valid collection settings for a single Slack message trigger %j', (settings) => {
    const trigger = { ...slack, config: { ...slack.config, collection: settings } };
    expect(agentSpecificationSchema.parse({ ...specification, triggers: [trigger] })).toMatchObject(
      {
        triggers: [trigger],
      }
    );
  });

  it.each([
    { quietSeconds: 0 },
    { quietSeconds: 1.5 },
    { maxSeconds: 120.5 },
    { maxSeconds: 601 },
    { maxSeconds: 14 },
    { groupBy: 'WORKSPACE' },
    { unknown: true },
  ])('rejects invalid collection settings %j', (invalid) => {
    expect(
      agentTriggerInputSchema.safeParse({
        ...slack,
        config: { ...slack.config, collection: { ...collection, ...invalid } },
      }).success
    ).toBe(false);
  });

  it.each([
    {
      type: 'SLACK_REACTION',
      connectionId: 'slack',
      config: { version: 1, channelIds: ['C1'], emoji: 'eyes', promptTemplate: 'Review' },
    },
    { type: 'SCHEDULE', config: { version: 1, cadence: 'DAILY' } },
    {
      type: 'GITHUB_ISSUE',
      connectionId: 'github',
      config: { version: 1, repositoryIds: ['123'], actions: ['labeled'] },
    },
  ])('rejects collection on $type', (trigger) => {
    const input = { ...trigger, description: 'Watch' };
    expect(agentTriggerInputSchema.safeParse(input).success).toBe(true);
    expect(
      agentTriggerInputSchema.safeParse({ ...input, config: { ...input.config, collection } })
        .success
    ).toBe(false);
  });

  it('requires a grouped trigger to be the only configured trigger, including paused ones', () => {
    const mixedTriggers = { ...specification, triggers: [slack, grouped] };
    expect(agentSpecificationSchema.safeParse(mixedTriggers).success).toBe(false);
    expect(
      agentSpecificationSchema.safeParse({ ...specification, triggers: [grouped, grouped] }).success
    ).toBe(false);
    expect(
      agentSpecificationSchema.safeParse({ ...specification, triggers: [slack, slack] }).success
    ).toBe(true);
  });

  it.each([
    { ...slack, connectionId: null },
    { ...slack, config: { version: 1, channelIds: [] } },
    { ...slack, config: { version: 2, channelIds: ['C-feedback'] } },
    { ...slack, config: { version: 1, repositoryIds: ['123'] } },
  ])('rejects an unresolved or incompatible Slack configuration: %j', (input) => {
    expect(agentTriggerInputSchema.safeParse(input).success).toBe(false);
  });

  it('supports deterministic GitHub triggers without AI criteria', () => {
    expect(
      agentTriggerInputSchema.parse({
        type: 'GITHUB_ISSUE',
        connectionId: 'github-connection',
        description: 'Execute agent issues',
        config: {
          version: 1,
          repositoryIds: ['123'],
          actions: ['opened', 'labeled'],
          labels: ['agent'],
        },
      })
    ).toMatchObject({ filterInstructions: null });
  });

  it('supports schedule triggers without a provider connection', () => {
    expect(
      agentTriggerInputSchema.safeParse({
        type: 'SCHEDULE',
        description: 'Every weekday',
        config: {
          version: 1,
          cadence: 'DAILY',
          scheduledTime: '09:00',
          timezone: 'America/New_York',
        },
      }).success
    ).toBe(true);
  });

  it('rejects a schedule trigger that names a connection', () => {
    expect(
      agentTriggerInputSchema.safeParse({
        type: 'SCHEDULE',
        connectionId: 'slack-connection',
        description: 'Every weekday',
        config: { version: 1, cadence: 'DAILY' },
      }).success
    ).toBe(false);
  });

  it.each([
    { version: 1, cadence: 'DAILY', scheduledTime: '09:00' },
    { version: 1, cadence: 'DAILY', scheduledTime: '25:00', timezone: 'UTC' },
    { version: 1, cadence: 'DAILY', scheduledTime: '09:00', timezone: 'not/a-zone' },
    { version: 1, cadence: 'DAILY', scheduledDayOfMonth: 15 },
    { version: 1, cadence: 'EVERY_MINUTE', scheduledTime: '09:00', timezone: 'UTC' },
  ])('rejects invalid schedule configuration: %j', (config) => {
    expect(
      agentTriggerInputSchema.safeParse({ type: 'SCHEDULE', description: 'Daily', config }).success
    ).toBe(false);
  });

  it('accepts an explicit monthly day', () => {
    expect(
      agentTriggerInputSchema.safeParse({
        type: 'SCHEDULE',
        description: 'Monthly',
        config: { version: 1, cadence: 'MONTHLY', scheduledDayOfMonth: 15 },
      }).success
    ).toBe(true);
  });
});

describe('agent run inputs', () => {
  it('rejects arbitrary provider payloads rather than treating them as trusted run context', () => {
    expect(
      agentRunInputSchema.safeParse({ version: 1, arbitraryPayload: { command: 'run' } }).success
    ).toBe(false);
  });

  it('accepts bounded normalized source context', () => {
    expect(
      agentRunInputSchema.parse({
        version: 1,
        eventId: 'Ev-1',
        sourceUrl: 'https://slack.com/archives/C/p123',
        context: [{ id: 'message-1', text: 'Packet unlocked' }],
      })
    ).toMatchObject({ eventId: 'Ev-1' });
  });
});
