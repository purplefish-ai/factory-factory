import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { describeRuleFixtures, readProjectConfig, repositoryRoot } from '../testing/rule-fixtures';

const workspaceQueryOwner = 'owned/workspace-queries.ts';
const userSettingsOwner = 'owned/user-settings-queries.ts';
const projectOwner = 'owned/project-queries.ts';
const subagentListOwner = 'owned/use-subagent-list.ts';
const codexAccountsOwner = 'owned/use-codex-accounts.ts';
const childWorkspacesOwner = 'owned/use-child-workspaces.ts';
const cliHealthOwner = 'owned/cli-health-queries.ts';
const cliHealthRefresh = 'owned/use-cli-health-refresh.ts';
const quickActionsOwner = 'owned/quick-action-queries.ts';
const slashCommandsOwner = 'owned/slash-command-queries.ts';
const portSharingOwner = 'owned/use-port-sharing.ts';

describeRuleFixtures('query-owner', {
  options: {
    groups: [
      {
        procedures: ['workspace.get', 'workspace.listForProject'],
        use: workspaceQueryOwner,
        owners: [workspaceQueryOwner],
        helpers: 'cache',
        reason: 'plain reads bypass the reconciler',
      },
      {
        procedures: ['userSettings.get', 'userSettings.update'],
        use: userSettingsOwner,
        owners: [userSettingsOwner],
        helpers: 'all',
        reason: 'its hooks share one cache strategy',
      },
      {
        procedures: ['userSettings.getProviderOptions'],
        use: userSettingsOwner,
        owners: [userSettingsOwner],
        helpers: 'cache',
        reason: 'its readers share one stale time',
      },
      {
        procedures: ['project.list', 'project.getBySlug'],
        use: projectOwner,
        owners: [projectOwner],
        helpers: 'cache',
        reason: 'its patches reach every list variant',
      },
      {
        procedures: ['session.listSubagents'],
        use: subagentListOwner,
        owners: [subagentListOwner],
        helpers: 'cache',
        reason: 'every reader loads every page',
      },
      {
        procedures: ['codexAccounts.list'],
        use: codexAccountsOwner,
        owners: [codexAccountsOwner],
        helpers: 'cache',
        reason: 'its readers share one stale time',
      },
      {
        procedures: ['workspace.listChildren'],
        use: childWorkspacesOwner,
        owners: [childWorkspacesOwner],
        helpers: 'cache',
        reason: 'its readers share one poll tier',
      },
      {
        procedures: ['admin.checkCLIHealth'],
        use: cliHealthOwner,
        owners: [cliHealthOwner, cliHealthRefresh],
        helpers: 'cache',
        reason: 'its readers share one cached check',
      },
      {
        procedures: ['session.listQuickActions'],
        use: quickActionsOwner,
        owners: [quickActionsOwner],
        helpers: 'cache',
        reason: 'its readers share one catalog read',
      },
      {
        procedures: ['project.listSlashCommands'],
        use: slashCommandsOwner,
        owners: [slashCommandsOwner],
        helpers: 'cache',
        reason: 'its readers reuse one disk read',
      },
      {
        procedures: ['portShare.getStatus'],
        use: portSharingOwner,
        owners: [portSharingOwner],
        helpers: 'cache',
        reason: 'its readers share one answer',
      },
    ],
  },
  rejected: [
    'const query = trpc.workspace.get.useQuery({ id });',
    'const query = trpc.workspace.listForProject.useSuspenseQuery(input);',
    'await utils.workspace.get.fetch({ id });',
    'await utils.workspace.listForProject.ensureData(input);',
    'void utils.workspace.get.prefetch({ id });',
    'utils.workspace.listForProject.setData(input, (old) => old);',
    'utils.workspace["get"].setData({ id }, detail);',
    'const options = utils.workspace.get.queryOptions({ id });',
    'const fetchDetail = utils.workspace.get.fetch;',
    "const key = getQueryKey(trpc.workspace.get, { id }, 'query');",
    'const key = getQueryKey(trpc.workspace.listForProject);',
    'const settings = trpc.userSettings.get.useQuery();',
    'const update = trpc.userSettings.update.useMutation();',
    'await utils.userSettings.get.invalidate();',
    'const cached = utils.userSettings.get.getData();',
    'const saved = await utils.client.userSettings.get.query();',
    'const key = getMutationKey(trpc.userSettings.update);',
    'const options = trpc.userSettings.getProviderOptions.useQuery();',
    'const projects = trpc.project.list.useQuery({ isArchived: false });',
    'const project = trpc.project.getBySlug.useQuery({ slug }, { enabled: !!slug });',
    'utils.project.list.setQueriesData(undefined, {}, (projects) => projects);',
    'const list = trpc.session.listSubagents.useInfiniteQuery(input, { getNextPageParam });',
    'await utils.session.listSubagents.fetchInfinite(input);',
    'const accounts = trpc.codexAccounts.list.useQuery(undefined, { enabled });',
    'utils.codexAccounts.list.setData(undefined, []);',
    'const children = trpc.workspace.listChildren.useQuery({ parentWorkspaceId });',
    "const key = getQueryKey(trpc.workspace.listChildren, { parentWorkspaceId }, 'query');",
    'const health = trpc.admin.checkCLIHealth.useQuery({ forceRefresh: false }, { staleTime });',
    'await utils.admin.checkCLIHealth.fetch({ forceRefresh: true });',
    'utils.admin.checkCLIHealth.setData({ forceRefresh: false }, health);',
    'const actions = trpc.session.listQuickActions.useQuery(undefined, { staleTime });',
    'const commands = trpc.project.listSlashCommands.useQuery({ projectId }, { staleTime });',
    'void utils.project.listSlashCommands.prefetch({ projectId });',
    'const status = trpc.portShare.getStatus.useQuery(undefined, { enabled });',
    'utils.portShare.getStatus.setData(undefined, { available: true });',
  ],
  accepted: [
    'await utils.workspace.get.invalidate({ id });',
    'await utils.workspace.listForProject.cancel(input);',
    'const cached = utils.workspace.listForProject.getData(input);',
    'const detail = await utils.client.workspace.get.query({ id }, { signal });',
    'const children = trpc.workspace.listForParent.useQuery({ id });',
    'const project = trpc.project.get.useQuery({ id });',
    "const key = getQueryKey(trpc.workspace.listForParent, { id }, 'query');",
    'await utils.codexAccounts.list.invalidate();',
    'await utils.workspace.listChildren.invalidate({ parentWorkspaceId });',
    'const create = trpc.codexAccounts.create.useMutation();',
    'const value = map.get.fetch();',
    'await utils.userSettings.getProviderOptions.invalidate();',
    'const options = useProviderOptions(undefined, { enabled });',
    'const test = trpc.userSettings.testCustomCommand.useMutation();',
    'const key = getMutationKey(trpc.workspace.get);',
    'const settings = useUserSettings({ enabled });',
    'await utils.project.list.invalidate();',
    'await utils.project.getBySlug.invalidate();',
    'const project = trpc.project.getById.useQuery({ id });',
    'await utils.session.listSubagents.invalidate({ sessionId });',
    'const list = useSubagentList(sessionId, enabled);',
    'await utils.admin.checkCLIHealth.invalidate();',
    'syncGitHubCLIHealth(utils.admin.checkCLIHealth, github);',
    'const health = useCLIHealth();',
    'const actions = useQuickActions();',
    'await utils.project.listSlashCommands.invalidate({ projectId });',
    'const commands = useProjectSlashCommands(projectId);',
    'await utils.portShare.getStatus.invalidate();',
    'const sharing = usePortSharing();',
    {
      // The configured owner is the one file allowed to build these options.
      source: 'utils.workspace.get.setData({ id }, detail); getQueryKey(trpc.workspace.get);',
      file: workspaceQueryOwner,
    },
    {
      source:
        'trpc.userSettings.update.useMutation(); utils.userSettings.get.setData(undefined, saved); trpc.userSettings.getProviderOptions.useQuery();',
      file: userSettingsOwner,
    },
    {
      source:
        'trpc.project.list.useQuery(input); trpc.project.getBySlug.useQuery({ slug }); utils.project.list.setQueriesData(undefined, {}, patch);',
      file: projectOwner,
    },
    {
      source: 'trpc.session.listSubagents.useInfiniteQuery(input, options);',
      file: subagentListOwner,
    },
    {
      source: 'trpc.codexAccounts.list.useQuery(undefined, { enabled });',
      file: codexAccountsOwner,
    },
    {
      source: 'trpc.workspace.listChildren.useQuery({ parentWorkspaceId }, { enabled });',
      file: childWorkspacesOwner,
    },
    {
      source: 'trpc.admin.checkCLIHealth.useQuery({ forceRefresh: false }, options);',
      file: cliHealthOwner,
    },
    {
      // Recheck fetches a fresh check and publishes it to the shared key.
      source:
        'const health = await utils.admin.checkCLIHealth.fetch({ forceRefresh: true }); utils.admin.checkCLIHealth.setData({ forceRefresh: false }, health);',
      file: cliHealthRefresh,
    },
    {
      source: 'trpc.session.listQuickActions.useQuery(undefined, options);',
      file: quickActionsOwner,
    },
    {
      source: 'trpc.project.listSlashCommands.useQuery({ projectId }, options);',
      file: slashCommandsOwner,
    },
    {
      source: 'trpc.portShare.getStatus.useQuery(undefined, { enabled, staleTime });',
      file: portSharingOwner,
    },
  ],
});

describe('query owners', () => {
  const projectConfig = readProjectConfig();
  const groupSchema = z.object({
    procedures: z.array(z.string()),
    use: z.string(),
    owners: z.array(z.string()),
    helpers: z.enum(['cache', 'all']),
    reason: z.string().min(20),
  });
  const groups = projectConfig.overrides.flatMap((override) => {
    const rule = override.rules['factory/query-owner'];
    return Array.isArray(rule)
      ? z.tuple([z.literal('error'), z.object({ groups: z.array(groupSchema) })]).parse(rule)[1]
          .groups
      : [];
  });

  it('names one owner module for each guarded procedure group', () => {
    expect(
      groups.map(({ procedures, use, owners, helpers }) => ({ procedures, use, owners, helpers }))
    ).toEqual([
      {
        procedures: ['workspace.get', 'workspace.listForProject'],
        use: 'src/client/data/workspace-queries.ts',
        owners: [
          'src/client/data/workspace-queries.ts',
          'src/client/data/workspace-cache-reconciler.ts',
        ],
        helpers: 'cache',
      },
      {
        procedures: ['userSettings.get', 'userSettings.update'],
        use: 'src/client/data/user-settings-queries.ts',
        owners: ['src/client/data/user-settings-queries.ts'],
        helpers: 'all',
      },
      {
        procedures: ['userSettings.getProviderOptions'],
        use: 'src/client/data/user-settings-queries.ts',
        owners: ['src/client/data/user-settings-queries.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['codexAccounts.list'],
        use: 'src/client/features/codex-accounts/use-codex-accounts.ts',
        owners: ['src/client/features/codex-accounts/use-codex-accounts.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['project.list', 'project.getBySlug'],
        use: 'src/client/data/project-queries.ts',
        owners: ['src/client/data/project-queries.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['workspace.listChildren'],
        use: 'src/client/features/workspace/use-child-workspaces.ts',
        owners: ['src/client/features/workspace/use-child-workspaces.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['session.listSubagents'],
        use: 'src/client/features/subagents/use-subagent-list.ts',
        owners: ['src/client/features/subagents/use-subagent-list.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['admin.checkCLIHealth'],
        use: 'src/client/data/cli-health-queries.ts',
        owners: [
          'src/client/data/cli-health-queries.ts',
          'src/client/data/use-cli-health-refresh.ts',
        ],
        helpers: 'cache',
      },
      {
        procedures: ['session.listQuickActions'],
        use: 'src/client/data/quick-action-queries.ts',
        owners: ['src/client/data/quick-action-queries.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['project.listSlashCommands'],
        use: 'src/client/data/slash-command-queries.ts',
        owners: ['src/client/data/slash-command-queries.ts'],
        helpers: 'cache',
      },
      {
        procedures: ['portShare.getStatus'],
        use: 'src/client/data/use-port-sharing.ts',
        owners: ['src/client/data/use-port-sharing.ts'],
        helpers: 'cache',
      },
    ]);
    for (const group of groups) {
      expect(group.owners).toContain(group.use);
    }
    for (const owner of groups.flatMap((group) => group.owners)) {
      expect(existsSync(join(repositoryRoot, owner))).toBe(true);
    }
  });
});
