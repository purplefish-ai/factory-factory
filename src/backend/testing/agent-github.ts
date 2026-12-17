import type { AgentGitHubSourcePort, AgentIssueEventPage } from '@/shared/agent-source';
import type { PrismaClient } from '@prisma-gen/client';

export async function seedPolledRepository(prisma: PrismaClient) {
  const project = await prisma.project.create({
    data: {
      name: 'Factory',
      slug: crypto.randomUUID(),
      repoPath: '/repo',
      worktreeBasePath: '/worktrees',
      githubOwner: 'org',
      githubRepo: 'repo',
    },
  });

  // An already-polled source: the next baseline resolves only after a poll cycle.
  const connection = await prisma.agentConnection.create({
    data: {
      provider: 'GITHUB',
      externalId: 'gh:repo-1',
      name: 'org/repo',
      sourceState: {
        create: {
          isReady: true,
          cursor: { version: 1, provider: 'GITHUB', committedHeadEventId: 'B', scan: null },
          health: { state: 'READY', reasonCode: null, updatedAt: new Date().toISOString() },
        },
      },
    },
  });

  const feed: AgentIssueEventPage['events'] = [
    { providerEventId: 'N', payload: null },
    { providerEventId: 'B', payload: null },
  ];

  return {
    projectId: project.id,
    connectionId: connection.id,
    source: { feed, onList: null as (() => Promise<void>) | null },
  };
}

export function createAgentServices(
  runtime: typeof import('@/backend/services/agent-definition'),
  source: Awaited<ReturnType<typeof seedPolledRepository>>['source']
) {
  const port: AgentGitHubSourcePort = {
    getRepositoryIdentity: async () => ({ id: 'repo-1', name: 'org/repo' }),
    listIssueEvents: async (input) => {
      const hook = source.onList;
      source.onList = null;
      await hook?.();
      return {
        events: source.feed.slice((input.page - 1) * 100, input.page * 100),
        nextPage: input.page * 100 < source.feed.length ? input.page + 1 : null,
      };
    },
    classifyError: () => 'unknown',
  };
  const poller = new runtime.AgentSourcePollService(port, () => 10);
  return {
    poller,
    agentRuntime: { recovery: undefined, activation: new runtime.AgentActivationService(poller) },
    agentManagementService: new runtime.AgentManagementService(),
    agentProposalService: new runtime.AgentProposalService(),
    slackConnectionService: new runtime.SlackConnectionService(
      { encrypt: (value) => value, decrypt: (value) => value },
      () => Promise.reject(new Error('Unexpected Slack call'))
    ),
    githubCLIService: {
      getAgentRepository: async () => ({ id: 'repo-1', name: 'org/repo', labels: ['agent'] }),
    },
    sessionProviderResolverService: {
      resolveDefaultsForWorkspaceCreation: async (
        provider?: 'CLAUDE' | 'CODEX',
        model?: string
      ) => ({ provider: provider ?? 'CLAUDE', model: model ?? 'sonnet' }),
    },
  };
}
