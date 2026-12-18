import { expect, it } from 'vitest';
import { prismaModelNames } from '@/backend/services/registry';
import { exportDataSchema } from '@/shared/schemas/export-data.schema';
import { recoveryMetadataSchema } from '@/shared/schemas/recovery-envelope.schema';
import fixed from '@/shared/testing/recovery-slack-connections-v8.fixture.json';
import { assertRecoveryModelCoverage, createBaseRecoveryManifest } from './data-backup-manifest';

it('declares question response and Claude profile recovery in the current manifest', () => {
  const manifest = createBaseRecoveryManifest();
  expect(manifest).toEqual({
    ...fixed.meta.recovery,
    profile: 'base-json-prompts-1',
    capabilities: { ...fixed.meta.recovery.capabilities, questionResponses: 1, prompts: 1 },
    coverage: [
      {
        model: 'AgentSlackThreadBinding',
        status: 'EXCLUDED',
        limitation: 'linked Slack thread provenance and tool authority absent.',
      },
      {
        model: 'AgentSlackDelivery',
        status: 'EXCLUDED',
        limitation: 'Slack send reservations and delivery receipts absent.',
      },
      {
        model: 'AgentSlackVerificationTarget',
        status: 'EXCLUDED',
        limitation: 'Slack activation verification target identities absent.',
      },
      {
        model: 'AgentSlackFollowup',
        status: 'EXCLUDED',
        limitation: 'Slack thread reply inbox and dispatch authority absent.',
      },
      {
        model: 'AgentBatch',
        status: 'EXCLUDED',
        limitation: 'Slack collection state and worker leases absent.',
      },
      {
        model: 'AgentBatchEvent',
        status: 'EXCLUDED',
        limitation: 'Slack batch membership absent.',
      },
      {
        model: 'ActivityPrompt',
        status: 'EXCLUDED',
        limitation: 'activity ledger prompt text is local analysis data with its own retention.',
      },
      {
        model: 'ActivityTurn',
        status: 'EXCLUDED',
        limitation: 'activity ledger turns are local analysis data, rebuilt from provider history.',
      },
      {
        model: 'WorkspaceActivity',
        status: 'EXCLUDED',
        limitation: 'activity ledger identity snapshots are local analysis data.',
      },
      {
        model: 'SeededTask',
        status: 'EXCLUDED',
        limitation:
          'records that this installation created a built-in task; it is per installation.',
      },
      ...fixed.meta.recovery.coverage,
      {
        model: 'ClaudeAccount',
        status: 'PARTIAL',
        limitation:
          'identity and label metadata; local profile directory, credentials and timestamps excluded.',
      },
      {
        model: 'SessionQuestionResponse',
        status: 'PARTIAL',
        limitation:
          'local answer summaries retain session, provider session and tool identities; restored for newly imported sessions; raw tool content and secret answer values excluded.',
      },
      {
        model: 'PromptAuthority',
        status: 'PARTIAL',
        limitation: 'permission is rotated on restore.',
      },
      {
        model: 'HumanSubmission',
        status: 'PARTIAL',
        limitation: 'restored work requires explicit review.',
      },
      {
        model: 'PromptAttempt',
        status: 'PARTIAL',
        limitation: 'evidence without live runtime ownership.',
      },
    ],
  });
  expect(manifest.coverage.map((entry) => entry.model).sort()).toEqual(
    [...prismaModelNames].sort()
  );
  expect(() => assertRecoveryModelCoverage(prismaModelNames)).not.toThrow();
  expect(createBaseRecoveryManifest()).not.toBe(manifest);
});
it('accepts the frozen Slack profile manifest without a question response classification', () => {
  expect(exportDataSchema.parse(fixed).meta).toEqual(fixed.meta);
  expect(fixed.meta.recovery.coverage.map(({ model }) => model)).not.toContain(
    'SessionQuestionResponse'
  );
});
it('rejects the question response section in the frozen Slack profile', () => {
  const mismatched = {
    ...fixed,
    data: {
      ...fixed.data,
      recovery: { ...fixed.data.recovery, questionResponses: { version: 1, responses: [] } },
    },
  };
  expect(exportDataSchema.safeParse(mismatched).success).toBe(false);
});
it('fails closed when the live registry gains or loses a model', () => {
  expect(() => assertRecoveryModelCoverage([...prismaModelNames, 'FutureModel'])).toThrow();
  expect(() => assertRecoveryModelCoverage(prismaModelNames.slice(1))).toThrow();
});

function previousManifest() {
  const manifest = createBaseRecoveryManifest();
  const { prompts: _prompts, ...capabilities } = manifest.capabilities;
  return {
    ...manifest,
    profile: 'base-json-question-responses-1',
    capabilities,
    coverage: manifest.coverage.filter(
      ({ model }) => !['HumanSubmission', 'PromptAuthority', 'PromptAttempt'].includes(model)
    ),
  };
}
it('accepts the earlier question-response profile and rejects partial reaction model coverage', () => {
  const manifest = previousManifest();
  const reactionModels = new Set([
    'AgentSlackThreadBinding',
    'AgentSlackDelivery',
    'AgentSlackVerificationTarget',
    'AgentSlackFollowup',
    'ClaudeAccount',
  ]);
  const legacy = {
    ...manifest,
    coverage: manifest.coverage.filter(({ model }) => !reactionModels.has(model)),
  };
  const mixed = {
    ...manifest,
    coverage: manifest.coverage.filter(({ model }) => model !== 'AgentSlackVerificationTarget'),
  };
  expect(recoveryMetadataSchema.safeParse(legacy).success).toBe(true);
  expect(recoveryMetadataSchema.safeParse(mixed).success).toBe(false);
});

it('accepts question-response backups with Slack reaction models and no follow-up inbox', () => {
  const manifest = previousManifest();
  expect(
    recoveryMetadataSchema.safeParse({
      ...manifest,
      coverage: manifest.coverage.filter(({ model }) => model !== 'AgentSlackFollowup'),
    }).success
  ).toBe(true);
});

it('accepts backups that classify the activity ledger but not the seeded-task marker', () => {
  const manifest = previousManifest();
  expect(manifest.coverage.some(({ model }) => model === 'SeededTask')).toBe(true);
  expect(
    recoveryMetadataSchema.safeParse({
      ...manifest,
      coverage: manifest.coverage.filter(({ model }) => model !== 'SeededTask'),
    }).success
  ).toBe(true);
});

it('accepts prior backups without batch history and rejects incomplete batch classifications', () => {
  const manifest = previousManifest();
  const coverage = manifest.coverage.filter(({ model }) => model !== 'AgentBatch');
  expect(recoveryMetadataSchema.safeParse({ ...manifest, coverage }).success).toBe(false);
  expect(
    recoveryMetadataSchema.safeParse({
      ...manifest,
      coverage: coverage.filter(({ model }) => model !== 'AgentBatchEvent'),
    }).success
  ).toBe(true);
});
