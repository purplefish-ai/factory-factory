import { z } from 'zod';
import { automationDefinitionsRecoverySchema } from './automation-definitions-recovery.schema';
import {
  periodicConfigRecoverySchema,
  periodicHistoryRecoverySchema,
} from './periodic-recovery.schema';
import {
  questionResponsesRecoveryProfile,
  questionResponsesRecoverySchema,
} from './question-responses-recovery.schema';
import { baseJsonSectionSchema } from './recovery-json-storage.schema';
import { slackConnectionsRecoverySchema } from './slack-connections-recovery.schema';

const coverageEntrySchema = z.strictObject({
  model: z.string(),
  status: z.enum(['PARTIAL', 'EXCLUDED']),
  limitation: z.string(),
});
type Coverage = Omit<z.infer<typeof coverageEntrySchema>, 'model'>;
const partial = (limitation: string): Coverage => ({ status: 'PARTIAL', limitation });
const excluded = (limitation: string): Coverage => ({ status: 'EXCLUDED', limitation });

// Frozen base-1 profile: importer compatibility must not depend on today's registry.
export const r4aModelCoverage = {
  Project: partial(
    'configuration/paths; no encrypted tracker configuration restore or repository files.'
  ),
  Workspace: partial(
    'base metadata; worktree contents, complete origin history and live workflow/process authority excluded; physical nullable-JSON fidelity unproven.'
  ),
  WorkspaceMetadata: partial(
    'existing generated summaries/provenance fields when parent is accepted; no full-domain recovery claim.'
  ),
  WorkspaceRunScript: partial(
    'command/cleanup and inert runtime disposition; postRunCommand absent and PID/port/start authority excluded.'
  ),
  CodexAccount: partial(
    'identity/label metadata; owner may remap identity; native home, credentials, timestamps and executable login authority excluded.'
  ),
  AgentSession: partial(
    'base metadata/provider history identities; provider history bytes/live process and physical nullable-JSON fidelity excluded.'
  ),
  TerminalSession: partial('label/metadata; process identities and terminal bytes excluded.'),
  UserSettings: partial(
    'exported preference subset; keys, credentials, workspace ordering and caches excluded.'
  ),
  WorkspacePR: partial(
    'existing associations/cache; no exact normalized full ledger guarantee and physical nullable-JSON fidelity unproven.'
  ),
  WorkspacePRMonitoring: partial(
    'base configuration/history; restored disabled, no executable monitoring authority.'
  ),
  WorkspacePRDedicatedSession: partial(
    'existing base association where valid accepted owner graph exists; not an independent session/history payload.'
  ),
  WorkspacePREvent: partial(
    'flattened raw event/effect evidence; no proof of omitted original members or original frozen ordering; unfinished effects inert.'
  ),
  WorkspacePRDelivery: partial(
    'only evidence represented through base events; exact normalized delivery/membership/order not included.'
  ),
  WorkspacePRDiscovery: partial(
    'base scheduling/cache fields where present; defaults otherwise, not delivery authority or full retained history.'
  ),
  DecisionLog: excluded('generic decision history absent.'),
  WorkspaceLaunchOrigin: excluded('original launch provenance absent.'),
  WorkspaceChildOrigin: excluded(
    'original retained/deleted-child provenance absent; import-created invalidation/origin bookkeeping is not source recovery.'
  ),
  WorkspaceNotification: excluded(
    'retained mailbox rows/revision/read/ack/supersession history absent.'
  ),
  WorkspaceMailState: excluded(
    'retained wake/cursor proof absent; live claims/leases are intentionally never restored.'
  ),
  AgentSessionLaunchOrigin: excluded('original session launch provenance absent.'),
  SessionLifecycleEvent: excluded('lifecycle history absent.'),
  ClosedSession: excluded('archive payload/metadata recovery absent.'),
  PeriodicTask: excluded('periodic configuration absent.'),
  PeriodicTaskExecution: excluded('periodic history absent.'),
  AgentDefinition: excluded('automation definitions absent.'),
  AgentConnection: excluded('automation connection configuration absent; secrets excluded.'),
  AgentTrigger: excluded('automation trigger configuration absent.'),
  AgentRun: excluded('automation run/effect history absent.'),
  AgentProposal: excluded('draft/accepted proposal provenance absent.'),
  AgentSourceState: excluded('source continuity state absent.'),
  AgentSourcePage: excluded('source pages absent.'),
  AgentSourceBaseline: excluded('source baselines absent.'),
  AgentSourceCheckpoint: excluded('source checkpoint proof absent.'),
  AgentSourceHead: excluded('source head proof absent.'),
  AgentEvent: excluded('automation retained events absent.'),
  AgentEvaluation: excluded('frozen automation decisions absent.'),
  AgentInitialDelivery: excluded('initial automation effect evidence absent.'),
} as const;

export const workspaceJsonModelCoverage = {
  ...r4aModelCoverage,
  Workspace: partial(
    'base metadata; Workspace.creationMetadata preserves SQL NULL versus top-level JSON null; worktree contents, complete origin history and live workflow/process authority excluded; WorkspacePR.observation and AgentSession.providerMetadata physical nullable-JSON fidelity unproven.'
  ),
};
export const baseJsonModelCoverage = {
  ...r4aModelCoverage,
  Workspace: partial(
    'base metadata; Workspace.creationMetadata preserves SQL NULL versus top-level JSON null; worktree contents, complete origin history and live workflow/process authority excluded.'
  ),
  WorkspacePR: partial(
    'existing associations/cache; WorkspacePR.observation preserves SQL NULL versus top-level JSON null for actual included PR rows; no exact normalized full ledger guarantee.'
  ),
  AgentSession: partial(
    'base metadata/provider history identities; AgentSession.providerMetadata preserves SQL NULL versus top-level JSON null; provider history bytes/live process excluded.'
  ),
};
export const periodicConfigModelCoverage = {
  ...baseJsonModelCoverage,
  PeriodicTask: partial(
    'complete scalar configuration and timestamps; restored disabled; source enabled state is reported, not restored as scheduling authority; periodic execution history excluded.'
  ),
};
export const periodicLinksModelCoverage = {
  ...periodicConfigModelCoverage,
  Workspace: partial(
    'base metadata; Workspace.periodicTaskId links to newly imported disabled tasks; Workspace.creationMetadata preserves SQL NULL versus top-level JSON null; worktree contents, complete origin history and live workflow/process authority excluded.'
  ),
};
export const periodicHistoryModelCoverage = {
  ...periodicLinksModelCoverage,
  PeriodicTask: partial(
    'complete scalar configuration and timestamps; restored disabled; source enabled state is reported, not restored as scheduling authority.'
  ),
  PeriodicTaskExecution: partial(
    'all supported retained execution scalars and canonical version-1 or legacy null launch snapshots with SQL NULL versus top-level JSON null fidelity; imported RUNNING rows become historical FAILED without asserting provider outcome; live execution and replay authority excluded.'
  ),
};
export const automationDefinitionsModelCoverage = {
  ...periodicHistoryModelCoverage,
  AgentDefinition: partial(
    'all supported scalar definition bodies and execution preferences, source revisions and timestamps; restored disabled; connections, event membership, proposal provenance, activation and run/evaluation history excluded.'
  ),
};
export const slackConnectionsModelCoverage = {
  Project: partial(
    'configuration/paths; no encrypted tracker configuration restore or repository files.'
  ),
  Workspace: partial(
    'base metadata; Workspace.periodicTaskId links to newly imported disabled tasks; Workspace.creationMetadata preserves SQL NULL versus top-level JSON null; worktree contents, complete origin history and live workflow/process authority excluded.'
  ),
  WorkspaceMetadata: partial(
    'existing generated summaries/provenance fields when parent is accepted; no full-domain recovery claim.'
  ),
  WorkspaceRunScript: partial(
    'command/cleanup and inert runtime disposition; postRunCommand absent and PID/port/start authority excluded.'
  ),
  CodexAccount: partial(
    'identity/label metadata; owner may remap identity; native home, credentials, timestamps and executable login authority excluded.'
  ),
  AgentSession: partial(
    'base metadata/provider history identities; AgentSession.providerMetadata preserves SQL NULL versus top-level JSON null; provider history bytes/live process excluded.'
  ),
  TerminalSession: partial('label/metadata; process identities and terminal bytes excluded.'),
  UserSettings: partial(
    'exported preference subset; keys, credentials, workspace ordering and caches excluded.'
  ),
  WorkspacePR: partial(
    'existing associations/cache; WorkspacePR.observation preserves SQL NULL versus top-level JSON null for actual included PR rows; no exact normalized full ledger guarantee.'
  ),
  WorkspacePRMonitoring: partial(
    'base configuration/history; restored disabled, no executable monitoring authority.'
  ),
  WorkspacePRDedicatedSession: partial(
    'existing base association where valid accepted owner graph exists; not an independent session/history payload.'
  ),
  WorkspacePREvent: partial(
    'flattened raw event/effect evidence; no proof of omitted original members or original frozen ordering; unfinished effects inert.'
  ),
  WorkspacePRDelivery: partial(
    'only evidence represented through base events; exact normalized delivery/membership/order not included.'
  ),
  WorkspacePRDiscovery: partial(
    'base scheduling/cache fields where present; defaults otherwise, not delivery authority or full retained history.'
  ),
  DecisionLog: excluded('generic decision history absent.'),
  WorkspaceLaunchOrigin: excluded('original launch provenance absent.'),
  WorkspaceChildOrigin: excluded(
    'original retained/deleted-child provenance absent; import-created invalidation/origin bookkeeping is not source recovery.'
  ),
  WorkspaceNotification: excluded(
    'retained mailbox rows/revision/read/ack/supersession history absent.'
  ),
  WorkspaceMailState: excluded(
    'retained wake/cursor proof absent; live claims/leases are intentionally never restored.'
  ),
  AgentSessionLaunchOrigin: excluded('original session launch provenance absent.'),
  SessionLifecycleEvent: excluded('lifecycle history absent.'),
  ClosedSession: excluded('archive payload/metadata recovery absent.'),
  PeriodicTask: partial(
    'complete scalar configuration and timestamps; restored disabled; source enabled state is reported, not restored as scheduling authority.'
  ),
  PeriodicTaskExecution: partial(
    'all supported retained execution scalars and canonical version-1 or legacy null launch snapshots with SQL NULL versus top-level JSON null fidelity; imported RUNNING rows become historical FAILED without asserting provider outcome; live execution and replay authority excluded.'
  ),
  AgentDefinition: partial(
    'all supported scalar definition bodies and execution preferences, source revisions and timestamps; restored disabled; connection bindings, event membership, proposal provenance, activation and run/evaluation history excluded.'
  ),
  AgentConnection: partial(
    'SLACK connection identity, name, source enabled state and timestamps; restored disabled and without credentials; GitHub connections, credentials and live connection authority excluded.'
  ),
  AgentTrigger: excluded('automation trigger configuration absent.'),
  AgentRun: excluded('automation run/effect history absent.'),
  AgentProposal: excluded('draft/accepted proposal provenance absent.'),
  AgentSourceState: excluded('source continuity state absent.'),
  AgentSourcePage: excluded('source pages absent.'),
  AgentSourceBaseline: excluded('source baselines absent.'),
  AgentSourceCheckpoint: excluded('source checkpoint proof absent.'),
  AgentSourceHead: excluded('source head proof absent.'),
  AgentEvent: excluded('automation retained events absent.'),
  AgentEvaluation: excluded('frozen automation decisions absent.'),
  AgentInitialDelivery: excluded('initial automation effect evidence absent.'),
} as const;
const slackReactionModelCoverage = {
  AgentSlackThreadBinding: excluded('linked Slack thread provenance and tool authority absent.'),
  AgentSlackDelivery: excluded('Slack send reservations and delivery receipts absent.'),
  AgentSlackVerificationTarget: excluded('Slack activation verification target identities absent.'),
};
const slackFollowupModelCoverage = {
  AgentSlackFollowup: excluded('Slack thread reply inbox and dispatch authority absent.'),
};
const batchModelCoverage = {
  AgentBatch: excluded('Slack collection state and worker leases absent.'),
  AgentBatchEvent: excluded('Slack batch membership absent.'),
};
export const questionResponsesModelCoverage = {
  ...slackReactionModelCoverage,
  ...slackFollowupModelCoverage,
  ...batchModelCoverage,
  ...slackConnectionsModelCoverage,
  ClaudeAccount: partial(
    'identity and label metadata; local profile directory, credentials and timestamps excluded.'
  ),
  SessionQuestionResponse: partial(
    'local answer summaries retain session, provider session and tool identities; restored for newly imported sessions; raw tool content and secret answer values excluded.'
  ),
};

const exclusions = [
  'SECRETS_AND_ENCRYPTION_KEYS',
  'NATIVE_ACCOUNT_HOMES',
  'WORKTREE_AND_REPOSITORY_CONTENTS',
  'PROVIDER_OWNED_HISTORY',
  'LIVE_PROCESS_IDS_AND_RUNTIME_LEASES',
  'PHYSICAL_NULLABLE_JSON_FIDELITY',
] as const;
export const recoverySectionsSchema = z.strictObject({
  baseJson: baseJsonSectionSchema.optional(),
  periodicConfig: periodicConfigRecoverySchema.optional(),
  periodicHistory: periodicHistoryRecoverySchema.optional(),
  automationDefinitions: automationDefinitionsRecoverySchema.optional(),
  slackConnections: slackConnectionsRecoverySchema.optional(),
  questionResponses: questionResponsesRecoverySchema.optional(),
});
export const recoveryMetadataSchema = z
  .strictObject({
    version: z.literal(1),
    profile: z.enum([
      'base-1',
      'base-json-workspace-1',
      'base-json-1',
      'base-json-periodic-config-1',
      'base-json-periodic-links-1',
      'base-json-periodic-history-1',
      'base-json-automation-definitions-1',
      'base-json-slack-connections-1',
      questionResponsesRecoveryProfile,
    ]),
    status: z.literal('PARTIAL'),
    capabilities: z.strictObject({
      baseJson: z.literal(1).optional(),
      periodicConfig: z.literal(1).optional(),
      periodicHistory: z.literal(1).optional(),
      automationDefinitions: z.literal(1).optional(),
      slackConnections: z.literal(1).optional(),
      questionResponses: z.literal(1).optional(),
    }),
    coverage: z.array(coverageEntrySchema),
    exclusions: z.array(z.enum(exclusions)),
  })
  .superRefine((metadata, ctx) => {
    const slack =
      metadata.profile === 'base-json-slack-connections-1' ||
      metadata.profile === questionResponsesRecoveryProfile;
    if (
      slack !== Object.hasOwn(metadata.capabilities, 'slackConnections') ||
      (slack && metadata.capabilities.slackConnections !== 1)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Slack profile capabilities do not match' });
    }
    const questionResponses = metadata.profile === questionResponsesRecoveryProfile;
    if (
      questionResponses !== Object.hasOwn(metadata.capabilities, 'questionResponses') ||
      (questionResponses && metadata.capabilities.questionResponses !== 1)
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Question response profile capabilities do not match',
      });
    }
  })
  .superRefine((metadata, ctx) => {
    const workspaceJson = metadata.profile !== 'base-1';
    const periodic = [
      'base-json-periodic-config-1',
      'base-json-periodic-links-1',
      'base-json-periodic-history-1',
      'base-json-automation-definitions-1',
      'base-json-slack-connections-1',
      questionResponsesRecoveryProfile,
    ].includes(metadata.profile);
    const slack =
      metadata.profile === 'base-json-slack-connections-1' ||
      metadata.profile === questionResponsesRecoveryProfile;
    const automation = slack || metadata.profile === 'base-json-automation-definitions-1';
    const history = automation || metadata.profile === 'base-json-periodic-history-1';
    if (
      automation !== Object.hasOwn(metadata.capabilities, 'automationDefinitions') ||
      (automation && metadata.capabilities.automationDefinitions !== 1)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Automation profile capabilities do not match' });
    }
    if (
      history !== Object.hasOwn(metadata.capabilities, 'periodicHistory') ||
      (history && metadata.capabilities.periodicHistory !== 1)
    ) {
      ctx.addIssue({ code: 'custom', message: 'History profile capabilities do not match' });
    }
    if (
      periodic !== Object.hasOwn(metadata.capabilities, 'periodicConfig') ||
      (periodic && metadata.capabilities.periodicConfig !== 1)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Periodic profile capabilities do not match' });
    }
    if (
      workspaceJson !== Object.hasOwn(metadata.capabilities, 'baseJson') ||
      (workspaceJson && metadata.capabilities.baseJson !== 1)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Profile capabilities do not match' });
    }
  })
  .superRefine((metadata, ctx) => {
    const full = !['base-1', 'base-json-workspace-1'].includes(metadata.profile);
    const expected = new Map<string, Coverage>(
      Object.entries(
        {
          'base-1': r4aModelCoverage,
          'base-json-workspace-1': workspaceJsonModelCoverage,
          'base-json-1': baseJsonModelCoverage,
          'base-json-periodic-config-1': periodicConfigModelCoverage,
          'base-json-periodic-links-1': periodicLinksModelCoverage,
          'base-json-periodic-history-1': periodicHistoryModelCoverage,
          'base-json-automation-definitions-1': automationDefinitionsModelCoverage,
          'base-json-slack-connections-1': slackConnectionsModelCoverage,
          [questionResponsesRecoveryProfile]: questionResponsesModelCoverage,
        }[metadata.profile]
      )
    );
    // Existing envelopes of this profile predate the excluded Slack reaction models.
    // Their absence carries no restore authority and remains compatible.
    const slackReactionModels = Object.keys(slackReactionModelCoverage);
    const slackFollowupModels = Object.keys(slackFollowupModelCoverage);
    const includesFollowup = metadata.coverage.some(({ model }) =>
      slackFollowupModels.includes(model)
    );
    if (
      metadata.profile === questionResponsesRecoveryProfile &&
      !includesFollowup &&
      !metadata.coverage.some(({ model }) => slackReactionModels.includes(model))
    ) {
      slackReactionModels.forEach((model) => expected.delete(model));
    }
    // Older envelopes never carried this inbox or its dispatch authority.
    if (metadata.profile === questionResponsesRecoveryProfile && !includesFollowup) {
      slackFollowupModels.forEach((model) => expected.delete(model));
    }
    // Collection state and membership were introduced together. Neither is restored.
    const batchModels = Object.keys(batchModelCoverage);
    if (
      metadata.profile === questionResponsesRecoveryProfile &&
      !metadata.coverage.some(({ model }) => batchModels.includes(model))
    ) {
      batchModels.forEach((model) => expected.delete(model));
    }
    // Earlier envelopes of this profile predate registered Claude accounts.
    if (
      metadata.profile === questionResponsesRecoveryProfile &&
      !metadata.coverage.some(({ model }) => model === 'ClaudeAccount')
    ) {
      expected.delete('ClaudeAccount');
    }
    for (const entry of metadata.coverage) {
      const canonical = expected.get(entry.model);
      if (
        !canonical ||
        canonical.status !== entry.status ||
        canonical.limitation !== entry.limitation
      ) {
        ctx.addIssue({ code: 'custom', message: `Invalid base-1 classification: ${entry.model}` });
      }
      expected.delete(entry.model);
    }
    if (expected.size) {
      ctx.addIssue({ code: 'custom', message: 'Missing base-1 model classifications' });
    }
    if (
      metadata.exclusions.length !== exclusions.length - Number(full) ||
      new Set(metadata.exclusions).size !== exclusions.length - Number(full) ||
      (full && metadata.exclusions.includes('PHYSICAL_NULLABLE_JSON_FIDELITY'))
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Exactly the base-1 global exclusions are required',
      });
    }
  });
export type RecoveryMetadata = z.infer<typeof recoveryMetadataSchema>;
