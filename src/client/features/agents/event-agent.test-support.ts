import {
  agentListItemSchema,
  agentSummarySchema,
  managedAgentSchema,
} from '@/shared/agent-management';
import { agentProjectSourcesSchema } from '@/shared/agent-validation';

/** Canonical public shape for visual fixtures; ownership/CAS use real integration owners. */
export function eventAgentFixture() {
  const trigger = {
    id: 'saved-event:github',
    isConfigured: true,
    triggerRevision: 1,
    activationGeneration: 0,
    activationState: 'PAUSED',
    pausedReasonCode: null,
    isEnabled: false,
    configuration: {
      type: 'GITHUB_ISSUE',
      connectionId: 'github-connection',
      description: 'Investigate labeled issues',
      filterInstructions: null,
      config: { version: 1, repositoryIds: ['repo-1'], actions: ['labeled'], labels: ['agent'] },
    },
    capability: {
      status: 'SUPPORTED',
      reasonCode: 'SUPPORTED',
      explanation: 'The trigger settings and selected source are supported.',
    },
    sourceName: 'example/repo',
    sourceHealth: null,
    pendingVerification: null,
  };
  return managedAgentSchema.parse({
    id: 'event-agent',
    projectId: 'owner',
    name: 'Investigate labeled issues',
    instructions: 'Investigate labeled issues and propose a focused fix.',
    managementRevision: 2,
    definitionRevision: 1,
    isEnabled: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    executionConfig: { version: 1 },
    configurationMembership: 'KNOWN',
    specification: {
      name: 'Investigate labeled issues',
      instructions: 'Investigate labeled issues and propose a focused fix.',
      executionConfig: { version: 1 },
      triggers: [{ ...trigger.configuration, id: trigger.id }],
    },
    configuredTriggers: [trigger],
    retainedTriggers: [],
    retainedNextCursor: null,
  });
}

export function slackReactionAgentFixture() {
  const base = eventAgentFixture();
  const rules = [
    { emoji: 'mag', description: 'Investigate', promptTemplate: 'Find the cause.' },
    { emoji: 'test_tube', description: 'Reproduce', promptTemplate: 'Write a minimal repro.' },
  ].map(({ emoji, description, promptTemplate }) => ({
    id: `saved-rule:${emoji}`,
    type: 'SLACK_REACTION',
    connectionId: 'slack-connection',
    description,
    config: { version: 1, channelIds: ['C1'], emoji, promptTemplate },
  }));
  return managedAgentSchema.parse({
    ...base,
    specification: {
      ...base.specification,
      triggers: rules,
      slackReactionSettings: { version: 1, defaultReplyPolicy: 'THREAD' },
    },
    configuredTriggers: rules.map(({ id, ...configuration }) => ({
      ...base.configuredTriggers[0],
      id,
      configuration,
      sourceName: 'Company Slack',
    })),
  });
}

type EventAgentFixture = ReturnType<typeof eventAgentFixture>;
type EventTriggerFixture = EventAgentFixture['configuredTriggers'][number];

/**
 * The exact fields the backend writes for each trigger state: `pauseTriggers`
 * and `startTrigger` store `isEnabled: false` (PAUSED and STARTING), and only
 * `activate` stores `isEnabled: true`, together with ACTIVE. A reason is kept
 * only on a paused trigger whose start failed or expired.
 */
export function triggerInBackendState(
  trigger: EventTriggerFixture,
  state: 'PAUSED' | 'STARTING' | 'ACTIVE',
  pausedReasonCode: EventTriggerFixture['pausedReasonCode'] = null
): EventTriggerFixture {
  return {
    ...trigger,
    isEnabled: state === 'ACTIVE',
    activationState: state,
    pausedReasonCode: state === 'PAUSED' ? pausedReasonCode : null,
    // Only a STARTING Slack generation has a test message to wait for.
    pendingVerification: state === 'STARTING' ? trigger.pendingVerification : null,
  };
}

/**
 * A saved Slack trigger as the backend reads it with intake on and the app-level
 * token saved: supported, paused, named after the Slack connection.
 */
export function slackTriggerFixture(channelIds: string[] = ['C1']): EventTriggerFixture {
  const [saved] = eventAgentFixture().configuredTriggers;
  if (!saved) {
    throw new Error('The event agent fixture has no trigger');
  }
  return {
    ...saved,
    id: 'saved-event:slack',
    configuration: {
      type: 'SLACK_MESSAGE',
      connectionId: 'slack-connection',
      description: 'Answer questions in support channels',
      filterInstructions: null,
      isEnabled: false,
      config: {
        version: 1,
        channelIds,
        context: { includeThread: true, nearbyMessageCount: 0 },
      },
    },
    sourceName: 'Company Slack',
  };
}

/** What Enable shows for a Slack trigger: a fresh code, every channel waiting, ten minutes. */
export interface SlackEnableFixture {
  /** The message for a trigger's new generation; the backend issues a new code each time. */
  message: (triggerId: string, generation: number) => string;
  startedAt: string;
  /** Channel names Enable verified, by ID; the backend stores null when none was resolved. */
  channelNames: Record<string, string>;
}
const FIXTURE_CODES = ['7kq2-m9xh-c4tr', '3jw8-p2nd-v6hx', 'r5tc-8mzk-q2ye'];
const SLACK_ENABLE: SlackEnableFixture = {
  message: (triggerId, generation) => {
    const index = [...triggerId].reduce((sum, character) => sum + character.charCodeAt(0), 0);
    const code = FIXTURE_CODES[(index + generation - 1) % FIXTURE_CODES.length];
    return `Factory Factory check ${code}`;
  },
  startedAt: '2026-11-12T09:00:00.000Z',
  channelNames: { C1: '#support', C2: '#customer-feedback' },
};
function slackPending(trigger: EventTriggerFixture, generation: number, slack: SlackEnableFixture) {
  const configuration = trigger.configuration;
  if (configuration?.type !== 'SLACK_MESSAGE') {
    return null;
  }
  return {
    message: slack.message(trigger.id, generation),
    expiresAt: new Date(Date.parse(slack.startedAt) + 10 * 60 * 1000).toISOString(),
    // The backend lists each selected channel once.
    channels: [...new Set(configuration.config.channelIds)].map((channelId) => ({
      channelId,
      name: slack.channelNames[channelId] ?? null,
      verified: false,
    })),
  };
}

/** `pauseTriggers`: PAUSED on a new generation, with no reason. */
function pausedOnNewGeneration(trigger: EventTriggerFixture): EventTriggerFixture {
  return {
    ...triggerInBackendState(trigger, 'PAUSED'),
    activationGeneration: trigger.activationGeneration + 1,
  };
}

/**
 * What `automation.enable` returns: the definition is enabled and its
 * revision advances at once; each supported trigger that is not already
 * listening starts a new STARTING generation; an unsupported trigger that is
 * not paused is paused on a new generation, and every unsupported trigger
 * loses its activation reason. Retained records are untouched.
 */
export function backendEnable(
  agent: EventAgentFixture,
  slack: SlackEnableFixture = SLACK_ENABLE
): EventAgentFixture {
  return {
    ...agent,
    isEnabled: true,
    managementRevision: agent.managementRevision + 1,
    configuredTriggers: agent.configuredTriggers.map((trigger) => {
      if (trigger.capability.status !== 'SUPPORTED') {
        return trigger.activationState === 'PAUSED'
          ? { ...trigger, pausedReasonCode: null }
          : pausedOnNewGeneration(trigger);
      }
      if (trigger.activationState === 'ACTIVE' && trigger.isEnabled) {
        return trigger;
      }
      return {
        ...triggerInBackendState(trigger, 'STARTING'),
        activationGeneration: trigger.activationGeneration + 1,
        pendingVerification: slackPending(trigger, trigger.activationGeneration + 1, slack),
      };
    }),
  };
}

/** What the poll-cycle job writes once a starting GitHub trigger's baseline lands. */
export function backendActivate(agent: EventAgentFixture): EventAgentFixture {
  return {
    ...agent,
    configuredTriggers: agent.configuredTriggers.map((trigger) =>
      trigger.activationState === 'STARTING' && trigger.configuration?.type !== 'SLACK_MESSAGE'
        ? triggerInBackendState(trigger, 'ACTIVE')
        : trigger
    ),
  };
}

/**
 * What Slack completion writes when a channel's test message arrives: that
 * channel reads verified, and once every channel is, the trigger is ACTIVE.
 */
export function backendVerifySlackChannel(
  agent: EventAgentFixture,
  channelId: string
): EventAgentFixture {
  return {
    ...agent,
    configuredTriggers: agent.configuredTriggers.map((trigger) => {
      const pending = trigger.pendingVerification;
      if (trigger.activationState !== 'STARTING' || !pending) {
        return trigger;
      }
      const channels = pending.channels.map((channel) =>
        channel.channelId === channelId ? { ...channel, verified: true } : channel
      );
      return channels.every((channel) => channel.verified)
        ? triggerInBackendState(trigger, 'ACTIVE')
        : { ...trigger, pendingVerification: { ...pending, channels } };
    }),
  };
}

/** A starting generation whose window passed: paused on a new generation with the reason. */
export function backendExpireActivation(agent: EventAgentFixture): EventAgentFixture {
  return {
    ...agent,
    configuredTriggers: agent.configuredTriggers.map((trigger) =>
      trigger.activationState === 'STARTING'
        ? {
            ...triggerInBackendState(trigger, 'PAUSED', 'ACTIVATION_EXPIRED'),
            activationGeneration: trigger.activationGeneration + 1,
          }
        : trigger
    ),
  };
}

/**
 * What `automation.pause` returns: definition disabled, and every trigger of
 * the definition, configured or retained, paused on a new generation.
 */
export function backendPause(agent: EventAgentFixture): EventAgentFixture {
  return {
    ...agent,
    isEnabled: false,
    managementRevision: agent.managementRevision + 1,
    configuredTriggers: agent.configuredTriggers.map(pausedOnNewGeneration),
    retainedTriggers: agent.retainedTriggers.map(pausedOnNewGeneration),
  };
}

/**
 * How an automation reads after `automation.resetSource`: every trigger on the
 * source, configured or retained, is paused on a new generation and the source
 * reads reset. The definition keeps its enabled flag and management revision.
 */
export function backendResetSource(
  agent: EventAgentFixture,
  connectionId: string,
  updatedAt: string
): EventAgentFixture {
  const reset = (trigger: EventTriggerFixture): EventTriggerFixture =>
    trigger.configuration?.connectionId === connectionId
      ? {
          ...pausedOnNewGeneration(trigger),
          sourceHealth: { state: 'DISCONNECTED', reasonCode: 'GITHUB_SOURCE_RESET', updatedAt },
        }
      : trigger;
  return {
    ...agent,
    configuredTriggers: agent.configuredTriggers.map(reset),
    retainedTriggers: agent.retainedTriggers.map(reset),
  };
}

/**
 * What `automation.list` returns for an automation: its summary and its
 * configured triggers counted by the states the backend writes (listening is
 * ACTIVE with `isEnabled`, starting is STARTING, the rest are paused).
 */
export function eventSummaryFixture(agent: ReturnType<typeof eventAgentFixture>) {
  const count = (matches: (trigger: EventTriggerFixture) => boolean) =>
    agent.configuredTriggers.filter(matches).length;
  const listening = count((trigger) => trigger.isEnabled && trigger.activationState === 'ACTIVE');
  const starting = count((trigger) => trigger.activationState === 'STARTING');
  return agentListItemSchema.parse({
    ...agentSummarySchema.strip().parse(agent),
    triggerStates: {
      listening,
      starting,
      paused: agent.configuredTriggers.length - listening - starting,
    },
  });
}

/** Frontend-only discovery pages; credentials/native/source ports are never acquired. */
export function eventProjectSourcesFixture(
  projectId: string,
  connectionId?: string,
  cursor?: string
) {
  const channels =
    cursor === 'fixture-page-2'
      ? [
          { id: 'fixture-shared', name: 'Fixture shared channel' },
          { id: 'fixture-two', name: 'Fixture channel two' },
        ]
      : cursor === 'fixture-page-3'
        ? [{ id: 'fixture-three', name: 'Fixture channel three' }]
        : [
            { id: 'fixture-one', name: 'Fixture channel one' },
            { id: 'fixture-shared', name: 'Fixture shared channel' },
          ];
  return agentProjectSourcesSchema.parse({
    project: { id: projectId, name: 'Frontend fixture' },
    slack: {
      connections: [
        {
          id: 'fixture-slack',
          name: 'Fixture Slack',
          workspaceId: 'fixture-workspace',
          isEnabled: true,
          hasCredentials: false,
          hasAppToken: false,
          appId: null,
        },
      ],
      ...(connectionId === 'fixture-slack'
        ? {
            channels,
            nextCursor:
              cursor === 'fixture-page-3'
                ? null
                : cursor === 'fixture-page-2'
                  ? 'fixture-page-3'
                  : 'fixture-page-2',
          }
        : {}),
    },
    github: { error: 'Source discovery is unavailable in this frontend fixture.' },
  });
}
