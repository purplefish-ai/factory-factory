import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterceptorContext, ToolEvent } from './types';

const { attach, lookup, resolveRepository } = vi.hoisted(() => ({
  attach: vi.fn(),
  lookup: vi.fn(),
  resolveRepository: vi.fn(),
}));

vi.mock('@/backend/services/github', () => ({
  githubCLIService: { findRecentlyCreatedPR: lookup },
  prSnapshotService: {
    attachToolDiscoveredPRAndRefresh: attach,
  },
}));
vi.mock('./pr-create-repository', () => ({ resolvePRCreateRepository: resolveRepository }));

import { prDetectionInterceptor } from './pr-detection.interceptor';

const url = 'https://github.com/sample/project/pull/42';
const repository = { owner: 'sample', repo: 'project' };
const context: InterceptorContext = {
  workspaceId: 'parent',
  workingDir: '/workspace/parent',
  sessionId: 'session',
  subagentId: 'child',
  timestamp: new Date('2026-12-04T12:00:10.000Z'),
};
const launch = { homeDirectory: '/home/test', hasRepositoryContextOverride: false };
const start = new Date('2026-12-04T12:00:04.000Z');
const prefix = 'cd ~/worktrees/feature && ';
const create =
  'gh pr create --base main --head user/feature --title Test --body-file .tmp/pr-body.md';
const display =
  'gh pr view user/feature --json number,url,isDraft --jq \'"\\(.number) \\(.url) draft=\\(.isDraft)"\'';
const exactHeadView = 'gh pr view user/feature --json number,url,isDraft,state';
const viewOutput = `Usage: gh event listen\n{"number":42,"url":"${url}","state":"OPEN","isDraft":false}`;
const truncatedCreateOutput = 'Event subscriptions are in preview.\nSee gh event listen --help.';

function complete(
  command: string,
  content: string,
  overrides: Partial<ToolEvent> = {},
  toolContext = context
) {
  return prDetectionInterceptor.onToolComplete?.(
    {
      toolName: 'Bash',
      toolUseId: 'tool1',
      startedAt: start,
      prCreateLaunchContext: launch,
      input: { command },
      output: { content, isError: false },
      ...overrides,
    },
    toolContext
  );
}

describe('PR create fallback', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    resolveRepository.mockResolvedValue(repository);
    lookup.mockResolvedValue(url);
    attach.mockResolvedValue({ outcome: 'attached', prId: 'pr-42', syncStatus: 'synced' });
    await prDetectionInterceptor.start?.();
  });
  afterEach(async () => {
    await prDetectionInterceptor.stop?.();
  });

  it.each([
    [`${prefix}${create} 2>&1 | tail -1`, 'Event subscriptions are in preview.'],
    [`${prefix}${create} 2>&1 | tail -2`, 'Trailing help.\nEvent subscriptions are in preview.'],
    [`${prefix}${create} >/dev/null 2>&1; ${display}`, `42 ${url} draft=false`],
    [
      `${prefix}${create} >/dev/null 2>&1; ${display} 2>&1 | tail -1; gh pr view 99 --json state --jq .state`,
      `42 ${url} draft=false\nMERGED`,
    ],
    [
      `${prefix}sed -i '' 's/(RESULT)/(passed)/' .tmp/pr-body.md && ${create} 2>&1 | tail -1`,
      'Event subscriptions are in preview.',
    ],
  ])('looks up a PR after a truncated or formatted tool result', async (command, content) => {
    await complete(command, content);
    expect(resolveRepository).toHaveBeenCalledWith(
      expect.objectContaining({ directory: '~/worktrees/feature' }),
      context.workingDir,
      launch,
      expect.any(AbortSignal)
    );
    expect(lookup).toHaveBeenCalledWith({
      repository,
      headBranch: 'user/feature',
      baseBranch: 'main',
      startedAt: start,
      completedAt: context.timestamp,
      signal: expect.any(AbortSignal),
    });
    expect(attach).toHaveBeenCalledExactlyOnceWith(context.workspaceId, context.workingDir, url);
  });

  it('keeps direct URL attachment ahead of a fallback lookup', async () => {
    await complete(`${prefix}${create}`, `${url}\n`);
    expect(attach).toHaveBeenCalledExactlyOnceWith(context.workspaceId, context.workingDir, url);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('corroborates a URL-less create with an immediate exact-head view and the original GitHub time window', async () => {
    await complete(`${create} 2>&1 | tail -2`, truncatedCreateOutput);
    expect(lookup).not.toHaveBeenCalled();
    await complete(
      exactHeadView,
      viewOutput,
      { toolUseId: 'tool2', startedAt: new Date(context.timestamp.getTime() + 1000) },
      { ...context, timestamp: new Date(context.timestamp.getTime() + 2000) }
    );
    expect(lookup).toHaveBeenCalledExactlyOnceWith({
      repository,
      headBranch: 'user/feature',
      baseBranch: 'main',
      startedAt: start,
      completedAt: context.timestamp,
      signal: expect.any(AbortSignal),
    });
    expect(attach).toHaveBeenCalledExactlyOnceWith(context.workspaceId, context.workingDir, url);
  });

  it('keeps pending corroboration across an extra terminal update for the creation call', async () => {
    const command = `${create} 2>&1 | tail -2`;
    await complete(command, truncatedCreateOutput);
    await complete(command, '', { startedAt: undefined });
    await complete(exactHeadView, viewOutput, {
      toolUseId: 'tool2',
      startedAt: new Date(context.timestamp.getTime() + 1000),
    });
    expect(attach).toHaveBeenCalledExactlyOnceWith(context.workspaceId, context.workingDir, url);
  });

  it.each([
    '',
    'GraphQL: No commits between refs (createPullRequest)',
    `${truncatedCreateOutput}\nGraphQL: No commits between refs (createPullRequest)`,
  ])('does not look up a bare create without a valid truncation signal (%#)', async (output) => {
    await complete(`${create} 2>&1 | tail -2`, output);
    await complete(exactHeadView, viewOutput, {
      toolUseId: 'tool2',
      startedAt: new Date(context.timestamp.getTime() + 1000),
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([
    { command: exactHeadView.replace('user/feature', 'user/other') },
    { fields: { prCreateLaunchContext: { ...launch } } },
    { fields: { startedAt: new Date(context.timestamp.getTime() + 31_000) } },
    { toolContext: { ...context, workingDir: '/workspace/replaced' } },
    { toolContext: { ...context, subagentId: 'sibling' } },
  ])('rejects an exact-head pair with incorrect provenance (%#)', async (view) => {
    await complete(`${create} 2>&1 | tail -2`, truncatedCreateOutput);
    await complete(
      view.command ?? exactHeadView,
      viewOutput,
      {
        toolUseId: 'tool2',
        startedAt: new Date(context.timestamp.getTime() + 1000),
        ...view.fields,
      },
      view.toolContext
    );
    expect(lookup).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it.each([null, 'https://github.com/sample/project/pull/99'])(
    'rejects a missing, ambiguous or different GitHub match (%s)',
    async (lookupResult) => {
      lookup.mockResolvedValueOnce(lookupResult);
      await complete(`${create} 2>&1 | tail -2`, truncatedCreateOutput);
      await complete(exactHeadView, viewOutput, {
        toolUseId: 'tool2',
        startedAt: new Date(context.timestamp.getTime() + 1000),
      });
      expect(lookup).toHaveBeenCalledOnce();
      expect(attach).not.toHaveBeenCalled();
    }
  );

  it('skips an opaque suffix, failed tool output, and missing timing', async () => {
    await complete(
      `${prefix}${create} 2>&1 | tail -1; cd /other && pnpm review:pr stamp`,
      'Trailing help'
    );
    await complete(`${prefix}${create}`, '', { output: { content: 'Failed', isError: true } });
    await complete(`${prefix}${create}`, '', { startedAt: undefined });
    expect(resolveRepository).not.toHaveBeenCalled();
  });

  it('handles null and failed GitHub lookup without attaching', async () => {
    lookup.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('network unavailable'));
    await complete(`${prefix}${create}`, '');
    await complete(`${prefix}${create}`, '');
    expect(attach).not.toHaveBeenCalled();
  });

  it('discards a lookup from a stopped run even after restarting', async () => {
    const pending = Promise.withResolvers<string>();
    lookup.mockReturnValue(pending.promise);
    const completion = complete(`${prefix}${create}`, '');
    await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
    await prDetectionInterceptor.stop?.();
    await prDetectionInterceptor.start?.();
    pending.resolve(url);
    await completion;
    expect(attach).not.toHaveBeenCalled();
  });

  it('drains a started attachment before stop finishes', async () => {
    const pending = Promise.withResolvers<{ outcome: 'workspace_unavailable' }>();
    attach.mockReturnValue(pending.promise);
    const completion = complete(`${prefix}${create}`, '');
    await vi.waitFor(() => expect(attach).toHaveBeenCalled());
    const stopped = vi.fn();
    const stop = Promise.resolve(prDetectionInterceptor.stop?.()).then(stopped);
    await Promise.resolve();
    expect(stopped).not.toHaveBeenCalled();
    pending.resolve({ outcome: 'workspace_unavailable' });
    await Promise.all([completion, stop]);
    expect(stopped).toHaveBeenCalledOnce();
  });
});
