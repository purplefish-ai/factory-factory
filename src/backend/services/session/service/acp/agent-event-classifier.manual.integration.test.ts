import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
} from '@/backend/testing/integration-db';
import {
  batchFixturesSha256,
  type ClassifierGateOutcome,
  classificationPromptSha256,
  fixturePayload,
  loadClassifierFixtures,
  scoreClassifierGate,
} from '@/test-utils/agent-event-classifier-gate';
import { batchClassifierCases } from '@/test-utils/batch-classifier-fixtures';

/**
 * Live replay gate for natural-language event filters. It calls the real
 * provider through the production classifier, so it never runs in CI:
 *
 * RUN_AGENT_EVENT_CLASSIFIER_EVAL=1 AGENT_EVENT_CLASSIFIER_EVAL_PROVIDER=CLAUDE \
 *   pnpm test:integration src/backend/services/session/service/acp/agent-event-classifier.manual.integration.test.ts
 */
const enabled = process.env.RUN_AGENT_EVENT_CLASSIFIER_EVAL === '1';
const provider = process.env.AGENT_EVENT_CLASSIFIER_EVAL_PROVIDER === 'CODEX' ? 'CODEX' : 'CLAUDE';
const split = process.env.AGENT_EVENT_CLASSIFIER_EVAL_SPLIT === 'tuning' ? 'tuning' : 'heldOut';

describe.skipIf(!enabled)('live event classifier replay gate', () => {
  it(`${provider} ${split} fixtures`, () => replay('event'), 900_000);
  it.skipIf(split !== 'heldOut')(
    `${provider} batch heldOut fixtures`,
    () => replay('batch'),
    900_000
  );

  async function replay(kind: 'event' | 'batch') {
    const db = await createIntegrationDatabase();
    try {
      const { classifyAgentEvent } = await vi.importActual<
        typeof import('@/backend/services/session/service/metadata/agent-event-classifier')
      >('@/backend/services/session/service/metadata/agent-event-classifier');
      const fixtures = loadClassifierFixtures();
      const cases =
        kind === 'batch'
          ? batchClassifierCases
          : fixtures.cases
              .filter((item) => item.split === split)
              .map((item) => ({
                ...item,
                filterInstructions: fixtures.filters[item.filter] ?? '',
                eventContext: fixturePayload(item),
              }));
      const classifyCase = async (item: (typeof cases)[number]) => {
        const started = performance.now();
        const elapsed = () => Math.round(performance.now() - started);
        try {
          const result = await classifyAgentEvent(
            {
              provider,
              accountId: null,
              filterInstructions: item.filterInstructions,
              eventContext: item.eventContext,
            },
            AbortSignal.timeout(300_000)
          );
          const outcome: ClassifierGateOutcome = {
            id: item.id,
            decision: result.decision,
            latencyMs: elapsed(),
          };
          return { outcome, reason: result.reason, classifier: result.classifier };
        } catch (error) {
          const outcome: ClassifierGateOutcome = {
            id: item.id,
            decision: 'error',
            latencyMs: elapsed(),
          };
          const reason = error instanceof Error ? error.message : 'unknown error';
          return { outcome, reason, classifier: null };
        }
      };
      // Two workers match the classifier's concurrency limit, so latency is per call.
      const queue = [...cases];
      const worker = async () => {
        const done = [];
        for (let item = queue.shift(); item; item = queue.shift()) {
          done.push(await classifyCase(item));
        }
        return done;
      };
      const byId = new Map(
        (await Promise.all([worker(), worker()]))
          .flat()
          .map((result) => [result.outcome.id, result])
      );
      const results = cases.flatMap((item) => byId.get(item.id) ?? []);
      const score = scoreClassifierGate(
        cases,
        results.map((result) => result.outcome)
      );
      const identity = results.find((result) => result.classifier)?.classifier;
      const report = {
        provider,
        model: identity?.model ?? null,
        promptVersion: identity?.promptVersion ?? null,
        promptSha256: classificationPromptSha256(kind),
        ...(kind === 'batch' ? { fixturesSha256: batchFixturesSha256() } : {}),
        split,
        measuredAt: new Date().toISOString(),
        ...score,
        outcomes: results.map((result, index) => ({
          ...result.outcome,
          kind: cases[index]?.kind,
          obvious: cases[index]?.obvious,
          reason: result.reason,
        })),
      };
      const output = process.env.AGENT_EVENT_CLASSIFIER_EVAL_OUTPUT;
      if (output) {
        await writeFile(
          join(
            output,
            `${kind === 'batch' ? 'batch-' : ''}${provider.toLowerCase()}-${split}.json`
          ),
          `${JSON.stringify(report, null, 2)}\n`
        );
      }
      expect(score.failures).toEqual([]);
    } finally {
      await destroyIntegrationDatabase(db);
    }
  }
});
