import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@/client/data/trpc';
import type { AgentKind } from '@/client/lib/project-navigation';

type Outputs = inferRouterOutputs<AppRouter>;
export type EventAgent = Outputs['automation']['get'];
export type EventAgentSummary = Outputs['automation']['list']['items'][number];
export type EventDraftValidation = Outputs['automation']['validateDraft'];
export type EventProjectSources = Outputs['automation']['projectSources'];
export type EventRun = Outputs['automation']['runs']['items'][number];
export type EventEvaluation = Outputs['automation']['evaluations']['items'][number];
export type Agent = Outputs['periodicTask']['get'];
export type AgentListItem = Outputs['periodicTask']['list'][number];
export type AgentRun = Outputs['periodicTask']['listExecutions'][number];
export type AgentCadence = Agent['cadence'];
export type AgentProject = { id: string; name: string; slug: string; isArchived?: boolean };
export type AgentCreationKind = AgentKind | 'slack-reaction';
export interface AgentFormValues {
  runOnCreate?: boolean;
  name: string;
  prompt: string;
  cadence: AgentCadence;
  scheduledTime: string | null;
  timezone: string | null;
}
