import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterceptorContext, ToolEvent } from './types';

const { attach, attachFallback, lookup, resolveRepository } = vi.hoisted(() => ({
  attach: vi.fn(),
  attachFallback: vi.fn(),
  lookup: vi.fn(),
  resolveRepository: vi.fn(),
}));

vi.mock('@/backend/services/github', () => ({
  githubCLIService: { findRecentlyCreatedPR: lookup },
  prSnapshotService: {
    attachAndRefreshPR: attach,
    attachToolDiscoveredPRAndRefresh: attachFallback,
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

function complete(command: string, content: string, overrides: Partial<ToolEvent> = {}) {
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
    context
  );
}

describe('PR create fallback', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    resolveRepository.mockResolvedValue(repository);
    lookup.mockResolvedValue(url);
    const result = { success: true, snapshot: { prNumber: 42, prState: 'OPEN' } };
    attach.mockResolvedValue(result);
    attachFallback.mockResolvedValue(result);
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
    expect(attachFallback).toHaveBeenCalledExactlyOnceWith(
      context.workspaceId,
      context.workingDir,
      url
    );
    expect(attach).not.toHaveBeenCalled();
  });

  it('keeps direct URL attachment ahead of a fallback lookup', async () => {
    await complete(`${prefix}${create}`, `${url}\n`);
    expect(attach).toHaveBeenCalledExactlyOnceWith(context.workspaceId, url);
    expect(lookup).not.toHaveBeenCalled();
  });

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
    expect(attachFallback).not.toHaveBeenCalled();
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
    expect(attachFallback).not.toHaveBeenCalled();
  });

  it('drains a started attachment before stop finishes', async () => {
    const pending = Promise.withResolvers<{ success: false; reason: string }>();
    attachFallback.mockReturnValue(pending.promise);
    const completion = complete(`${prefix}${create}`, '');
    await vi.waitFor(() => expect(attachFallback).toHaveBeenCalled());
    const stopped = vi.fn();
    const stop = Promise.resolve(prDetectionInterceptor.stop?.()).then(stopped);
    await Promise.resolve();
    expect(stopped).not.toHaveBeenCalled();
    pending.resolve({ success: false, reason: 'claim_stale' });
    await Promise.all([completion, stop]);
    expect(stopped).toHaveBeenCalledOnce();
  });
});
