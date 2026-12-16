import { ApplicationError } from '@/backend/lib/application-error';
import {
  agentEvaluationCandidatesAccessor,
  type EvaluationCursor,
} from '@/backend/services/agent-definition/resources/agent-evaluation-candidates.accessor';
import {
  evaluationExplanations,
  MAX_FILTER_INSTRUCTIONS_LENGTH,
} from '@/backend/services/agent-definition/resources/agent-evaluation-explanations';
import { agentEvaluationAccessor } from '@/backend/services/agent-definition/resources/agent-evaluation.accessor';
import { agentRunAccessor } from '@/backend/services/agent-definition/resources/agent-run.accessor';
import {
  eventEligibility,
  permanentRuntimeStateReason,
  rawTriggerInput,
  triggerRevisions,
} from '@/backend/services/agent-definition/resources/agent-runtime-guards';
import { isRecordedSlackVerificationTarget } from '@/backend/services/agent-definition/resources/slack/slack-verification-target.accessor';
import type { BatchMember } from '@/shared/agent-collection';
import {
  agentEventPayloadSchema,
  agentResolvedExecutionConfigSchema,
  type AgentExecutionConfig,
  type AgentResolvedExecutionConfig,
  type AgentEvaluationInput,
  type AgentEventPayload,
} from '@/shared/agent-runtime';
import type { SessionProvider } from '@/shared/core/enums';
import {
  agentExecutionConfigSchema,
  agentTriggerInputSchema,
  type AgentTriggerInput,
} from '@/shared/schemas/agent-definition.schema';
import { matchAgentEvent } from './agent-event-matcher';
import {
  filterTooLongDecision,
  type SemanticFilterInput,
  type SemanticFilterOutcome,
  semanticDecision,
  unavailableDecision,
  unprovenProviderDecision,
} from './agent-semantic-filter';
import {
  isBatchClassifierProven,
  isClassifierProven,
  semanticFilterSupported,
} from './semantic-filter-gate';
import {
  type SlackContextConfig,
  type SlackContextEvent,
  type SlackContextOutcome,
  slackMessageItems,
} from './slack/slack-event-context';
import type {
  SlackReactionContextConfig,
  SlackReactionContextEvent,
  SlackReactionContextOutcome,
} from './slack/slack-reaction-context';

export interface AgentEvaluationPorts {
  resolveExecution(config: AgentExecutionConfig): Promise<AgentResolvedExecutionConfig>;
  now?: () => Date;
  classifyError?: (error: unknown) => { retryable: boolean; retryAfterMs?: number };
  /** Natural-language filter classifier; without it filtered triggers never dispatch. */
  classifyEvent?: (
    input: SemanticFilterInput,
    signal: AbortSignal
  ) => Promise<SemanticFilterOutcome>;
  /** Defaults to the checked-in live classifier gate. */
  isClassifierProven?: (provider: SessionProvider) => boolean;
  isBatchClassifierProven?: (provider: SessionProvider) => boolean;
  /** Bounded Slack thread and channel context; without it Slack matches never dispatch. */
  resolveSlackContext?: (
    event: SlackContextEvent,
    config: SlackContextConfig,
    signal: AbortSignal
  ) => Promise<SlackContextOutcome>;
  resolveSlackReactionContext?: (
    event: SlackReactionContextEvent,
    config: SlackReactionContextConfig,
    signal: AbortSignal
  ) => Promise<SlackReactionContextOutcome>;
}
type Decided = { decision: AgentEvaluationInput; retryable?: boolean; retryAfterMs?: number };
type Candidate = Awaited<
  ReturnType<typeof agentEvaluationCandidatesAccessor.pending>
>['candidates'][number];

export class AgentEventEvaluationService {
  private cursor: EvaluationCursor | null = null;
  private readonly pipeline: AgentEvaluationPipeline;
  constructor(private readonly ports: AgentEvaluationPorts) {
    this.pipeline = new AgentEvaluationPipeline(ports);
  }

  /** Starts the next pass from the first trigger, so newly activated triggers are not passed over. */
  restartRotation() {
    this.cursor = null;
  }

  async evaluatePendingEvents(signal: AbortSignal) {
    if (signal.aborted) {
      return;
    }
    let page = await agentEvaluationCandidatesAccessor.pending(this.cursor);
    if (!page.candidates.length && this.cursor) {
      page = await agentEvaluationCandidatesAccessor.pending(null);
    }
    for (const candidate of page.candidates) {
      if (signal.aborted) {
        return;
      }
      await this.evaluate(candidate, signal);
      this.cursor = { triggerId: candidate.trigger.id, eventId: candidate.event.id };
    }
    if (!page.candidates.length) {
      this.cursor = null;
    }
  }

  private async evaluate({ event, trigger, evaluation }: Candidate, signal: AbortSignal) {
    const now = this.ports.now?.() ?? new Date();
    const revisions = triggerRevisions(trigger);
    if (
      evaluation &&
      (await agentEvaluationCandidatesAccessor.settleUnavailable(evaluation.id, now))
    ) {
      return;
    }
    if (
      evaluation?.status === 'ERROR' &&
      (!evaluation.nextAttemptAt || evaluation.nextAttemptAt > now)
    ) {
      return;
    }
    if (evaluation?.status === 'MATCHED') {
      await agentRunAccessor.admitRun({ evaluationId: evaluation.id, ...revisions });
      return;
    }
    const { decision, retryable, retryAfterMs } = await this.pipeline.decide(
      { event, trigger },
      now,
      signal
    );
    if (signal.aborted) {
      return;
    }
    const result = await agentEvaluationAccessor.recordEvaluation(decision, {
      now,
      retryable,
      retryAfterMs,
      expectedAttemptCount: evaluation?.attemptCount,
    });
    if ('evaluationId' in result && decision.status === 'MATCHED') {
      await agentRunAccessor.admitRun({ evaluationId: result.evaluationId, ...revisions });
    }
  }
}

/** A common decision pipeline. Batches match the opening event and supply a frozen conversation. */
export class AgentEvaluationPipeline {
  constructor(private readonly ports: AgentEvaluationPorts) {}

  async decide(
    { event, trigger }: Pick<Candidate, 'event' | 'trigger'>,
    now: Date,
    signal: AbortSignal,
    members?: readonly BatchMember[]
  ): Promise<Decided> {
    const decision: AgentEvaluationInput = {
      eventId: event.id,
      agentDefinitionId: trigger.agentDefinitionId,
      triggerId: trigger.id,
      ...triggerRevisions(trigger),
      status: 'ERROR',
      reasonCode: 'INVALID_STORED_DATA',
      explanation: evaluationExplanations.invalidStoredData,
      executionConfig: { version: 1 },
      input: { version: 1, eventId: event.id, context: [] },
    };
    const unavailable = permanentRuntimeStateReason(trigger);
    if (unavailable) {
      Object.assign(decision, {
        status: unavailable === 'INVALID_STORED_DATA' ? 'ERROR' : 'SKIPPED',
        reasonCode: unavailable,
        explanation: evaluationExplanations.runtimeIneligible,
      });
      return { decision };
    }
    const payload = agentEventPayloadSchema.safeParse(event.payload);
    const settings = agentTriggerInputSchema.safeParse(rawTriggerInput(trigger));
    const execution = agentExecutionConfigSchema.safeParse(trigger.agentDefinition.executionConfig);
    if (!(payload.success && settings.success && execution.success)) {
      return { decision };
    }
    const eligibility = eventEligibility(trigger, event, now);
    if (eligibility) {
      Object.assign(decision, {
        status: eligibility === 'INVALID_STORED_DATA' ? 'ERROR' : 'SKIPPED',
        reasonCode: eligibility,
        explanation: evaluationExplanations.outsideBoundary,
      });
      return { decision };
    }
    Object.assign(decision, matchAgentEvent(payload.data, settings.data));
    if (decision.status !== 'MATCHED') {
      return { decision };
    }
    return await this.finishMatched(
      decision,
      payload.data,
      settings.data,
      execution.data,
      signal,
      members
    );
  }

  private async finishMatched(
    decision: AgentEvaluationInput,
    payload: AgentEventPayload,
    settings: AgentTriggerInput,
    execution: AgentExecutionConfig,
    signal: AbortSignal,
    members?: readonly BatchMember[]
  ): Promise<Decided> {
    if (
      settings.type === 'SLACK_REACTION' &&
      payload.provider === 'SLACK' &&
      payload.action === 'reaction_added'
    ) {
      return this.finishSlackReaction(
        decision,
        { id: decision.eventId, connectionId: settings.connectionId, payload },
        settings.config,
        execution,
        signal
      );
    }
    const resolved = await this.resolveMatch(decision, payload, execution, members);
    if (decision.status !== 'MATCHED') {
      return resolved;
    }
    // Context comes before the classifier: a run never starts, and no classifier
    // call is spent, on an event whose required context cannot be read.
    if (
      settings.type === 'SLACK_MESSAGE' &&
      payload.provider === 'SLACK' &&
      payload.action === 'message'
    ) {
      const first = members?.[0];
      const context = await this.slackContext(
        decision,
        {
          id: decision.eventId,
          connectionId: settings.connectionId,
          payload,
          ...(first ? { historyBeforeTs: first.payload.eventTs } : {}),
        },
        settings.config,
        signal
      );
      if (decision.status !== 'MATCHED') {
        return context;
      }
    }
    const filterInstructions = settings.filterInstructions;
    if (!filterInstructions) {
      return resolved;
    }
    const { provider } = agentResolvedExecutionConfigSchema.parse(decision.executionConfig);
    const event: SemanticFilterInput['event'] = members
      ? {
          kind: 'SLACK_BATCH',
          messages: members.map(({ role, payload }) => ({ role, text: payload.text })),
        }
      : payload;
    const result = await this.semanticFilter(
      decision,
      { provider, filterInstructions, event },
      signal,
      execution.provider
    );
    const { retryable, retryAfterMs, ...fields } = result;
    Object.assign(decision, fields);
    return { decision, retryable, retryAfterMs };
  }

  private async finishSlackReaction(
    decision: AgentEvaluationInput,
    event: SlackReactionContextEvent,
    config: SlackReactionContextConfig,
    execution: AgentExecutionConfig,
    signal: AbortSignal
  ): Promise<Decided> {
    try {
      if (await isRecordedSlackVerificationTarget(event.connectionId, event.payload)) {
        return skipSlackVerification(decision);
      }
    } catch {
      return markSlackContextFailure(decision, contextFailure('SLACK_CONTEXT_RETRY', true));
    }
    const resolved = await this.resolveMatch(decision, event.payload, execution);
    return decision.status === 'MATCHED'
      ? this.slackReactionContext(decision, event, config, signal)
      : resolved;
  }

  private async slackReactionContext(
    decision: AgentEvaluationInput,
    event: SlackReactionContextEvent,
    config: SlackReactionContextConfig,
    signal: AbortSignal
  ): Promise<Decided> {
    const outcome: SlackReactionContextOutcome = this.ports.resolveSlackReactionContext
      ? await this.ports
          .resolveSlackReactionContext(event, config, signal)
          .catch(() => contextFailure('SLACK_CONTEXT_RETRY', true))
      : contextFailure('SLACK_CONTEXT_UNAVAILABLE', false);
    if (outcome.status === 'VERIFICATION_MESSAGE') {
      return skipSlackVerification(decision);
    }
    if (outcome.status === 'RESOLVED') {
      decision.input = {
        ...decision.input,
        context: outcome.context,
        slackReaction: outcome.slackReaction,
        sourceUrl: outcome.sourceUrl,
      };
      return { decision };
    }
    return markSlackContextFailure(decision, outcome);
  }

  /** Appends the trigger's Slack context to the run input, or turns the match into an ERROR. */
  private async slackContext(
    decision: AgentEvaluationInput,
    event: SlackContextEvent,
    config: SlackContextConfig,
    signal: AbortSignal
  ): Promise<Decided> {
    const outcome: SlackContextOutcome = this.ports.resolveSlackContext
      ? await this.ports
          .resolveSlackContext(event, config, signal)
          .catch((): SlackContextOutcome => contextFailure('SLACK_CONTEXT_RETRY', true))
      : contextFailure('SLACK_CONTEXT_UNAVAILABLE', false);
    if (outcome.status === 'RESOLVED') {
      decision.input = {
        ...decision.input,
        context: [...(decision.input.context ?? []), ...outcome.context],
      };
      return { decision };
    }
    return markSlackContextFailure(decision, outcome);
  }

  /** Only a deterministic match reaches the classifier; anything but a clear match never runs. */
  private async semanticFilter(
    decision: AgentEvaluationInput,
    input: SemanticFilterInput,
    signal: AbortSignal,
    configuredProvider: SessionProvider | undefined
  ) {
    const grouped = 'kind' in input.event;
    const proven = grouped
      ? (this.ports.isBatchClassifierProven ?? isBatchClassifierProven)
      : (this.ports.isClassifierProven ?? isClassifierProven);
    if (!proven(input.provider)) {
      return unprovenProviderDecision(input.provider);
    }
    if (grouped && !configuredProvider && !semanticFilterSupported(undefined, proven)) {
      return unavailableDecision();
    }
    if (input.filterInstructions.length > MAX_FILTER_INSTRUCTIONS_LENGTH) {
      return filterTooLongDecision();
    }
    if (!this.ports.classifyEvent) {
      return unavailableDecision();
    }
    const outcome = await this.ports
      .classifyEvent(input, signal)
      .catch((): SemanticFilterOutcome => ({ status: 'FAILED', failure: 'FAILED' }));
    if (outcome.classifier) {
      decision.classifier = outcome.classifier;
    }
    return semanticDecision(outcome);
  }

  private async resolveMatch(
    decision: AgentEvaluationInput,
    payload: AgentEventPayload,
    execution: AgentExecutionConfig,
    members?: readonly BatchMember[]
  ): Promise<Decided> {
    try {
      decision.executionConfig = agentResolvedExecutionConfigSchema.parse(
        await this.ports.resolveExecution(execution)
      );
      decision.input = eventInput(decision.eventId, payload, members);
      return { decision };
    } catch (error) {
      const classified = this.ports.classifyError?.(error) ?? {
        retryable: !(
          error instanceof ApplicationError ||
          (error instanceof Error && error.name === 'ZodError')
        ),
      };
      Object.assign(decision, {
        status: 'ERROR',
        reasonCode: classified.retryable
          ? 'EXECUTION_RESOLUTION_RETRY'
          : 'INVALID_EXECUTION_CONFIG',
        explanation: classified.retryable
          ? evaluationExplanations.executionRetry
          : evaluationExplanations.invalidExecution,
      });
      return { decision, ...classified };
    }
  }
}
function contextFailure(
  reasonCode: 'SLACK_CONTEXT_RETRY' | 'SLACK_CONTEXT_UNAVAILABLE',
  retryable: boolean
): Extract<SlackContextOutcome, { status: 'FAILED' }> {
  return {
    status: 'FAILED',
    reasonCode,
    explanation: retryable
      ? evaluationExplanations.slackContextRetry
      : evaluationExplanations.slackContextUnavailable,
    retryable,
  };
}

function skipSlackVerification(decision: AgentEvaluationInput): Decided {
  Object.assign(decision, {
    status: 'SKIPPED',
    reasonCode: 'VERIFICATION_MESSAGE',
    explanation: evaluationExplanations.slackVerificationMessage,
  });
  return { decision };
}

function markSlackContextFailure(
  decision: AgentEvaluationInput,
  {
    reasonCode,
    explanation,
    retryable,
    retryAfterMs,
  }: Extract<SlackContextOutcome, { status: 'FAILED' }>
): Decided {
  Object.assign(decision, { status: 'ERROR', reasonCode, explanation });
  return { decision, retryable, ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };
}
function eventInput(eventId: string, payload: AgentEventPayload, members?: readonly BatchMember[]) {
  if (members) {
    return {
      version: 1 as const,
      eventId,
      sourceUrl: payload.sourceUrl,
      context: members.flatMap((member) =>
        slackMessageItems(member.id, member.payload, member.role)
      ),
    };
  }
  const context =
    payload.provider === 'GITHUB'
      ? [
          { id: `${eventId}:source`, text: githubSourceText(payload), url: payload.sourceUrl },
          { id: `${eventId}:title`, text: payload.issue.title, url: payload.sourceUrl },
          { id: `${eventId}:body`, text: payload.issue.body, url: payload.sourceUrl },
        ]
      : payload.action === 'message'
        ? slackMessageItems(eventId, payload)
        : [];
  return { version: 1 as const, eventId, sourceUrl: payload.sourceUrl, context };
}
/**
 * States where the event came from as task data, ahead of the issue's own text. The label is
 * JSON-quoted so a provider label cannot add lines to this item.
 */
function githubSourceText(payload: Extract<AgentEventPayload, { provider: 'GITHUB' }>) {
  const label = payload.action === 'labeled' && payload.issue.addedLabel;
  return [
    `Repository: ${payload.repositoryFullName}`,
    `Issue: #${payload.issue.number} ${payload.sourceUrl}`,
    `Trigger: ${payload.action}${label ? ` ${JSON.stringify(label)}` : ''}`,
  ].join('\n');
}
