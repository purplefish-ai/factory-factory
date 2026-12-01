import { describe, expect, it } from 'vitest';
import { getWorkspaceInitPolicy } from './init-policy';

describe('getWorkspaceInitPolicy', () => {
  it('returns creating worktree phase for NEW workspace', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'NEW',
      worktreePath: null,
      initErrorMessage: null,
    });

    expect(policy.phase).toBe('CREATING_WORKTREE');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Creating worktree...');
  });

  it('returns running init script phase for PROVISIONING workspace with worktree', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'PROVISIONING',
      worktreePath: '/tmp/worktree',
      initErrorMessage: null,
    });

    expect(policy.phase).toBe('RUNNING_INIT_SCRIPT');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Running init script...');
  });

  it('treats whitespace worktree as missing for PROVISIONING workspace', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'PROVISIONING',
      worktreePath: '   ',
      initErrorMessage: null,
    });

    expect(policy.phase).toBe('CREATING_WORKTREE');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Creating worktree...');
  });

  it('returns manual_resume policy for startup script failures after worktree creation', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'FAILED',
      worktreePath: '/tmp/worktree',
      initErrorMessage: 'npm install failed',
    });

    expect(policy.phase).toBe('READY_WITH_WARNING');
    expect(policy.dispatchPolicy).toBe('manual_resume');
    expect(policy.banner?.showPlay).toBe(true);
    expect(policy.banner?.showRetry).toBe(true);
  });

  it('blocks dispatch and offers no retry after an incomplete archive', () => {
    const message = 'Archive incomplete: remove failed. Archive again to finish.';
    const policy = getWorkspaceInitPolicy({
      status: 'FAILED',
      worktreePath: '/tmp/worktree',
      archiveIncomplete: true,
      initErrorMessage: message,
    });

    expect(policy.phase).toBe('BLOCKED_FAILED');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner).toMatchObject({ message, showRetry: false, showPlay: false });
  });

  it('blocks dispatch when workspace is READY but has no worktree path', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'READY',
      worktreePath: null,
      initErrorMessage: null,
    });

    expect(policy.phase).toBe('BLOCKED_FAILED');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Workspace is marked ready, but its worktree is missing.');
    expect(policy.banner?.showPlay).toBe(false);
    expect(policy.banner?.showRetry).toBe(true);
  });

  it('blocks dispatch when workspace is READY with warning but no worktree path', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'READY',
      worktreePath: null,
      initErrorMessage: 'init warning',
    });

    expect(policy.phase).toBe('BLOCKED_FAILED');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Workspace is marked ready, but its worktree is missing.');
  });

  it('blocks dispatch when workspace is READY with whitespace worktree path', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'READY',
      worktreePath: '   ',
      initErrorMessage: 'init warning',
    });

    expect(policy.phase).toBe('BLOCKED_FAILED');
    expect(policy.dispatchPolicy).toBe('blocked');
    expect(policy.banner?.message).toBe('Workspace is marked ready, but its worktree is missing.');
  });

  it('shows dismissable warning for READY status with init error (non-blocking)', () => {
    const policy = getWorkspaceInitPolicy({
      status: 'READY',
      worktreePath: '/tmp/worktree',
      initErrorMessage: 'init warning',
    });

    expect(policy.phase).toBe('READY_WITH_WARNING');
    expect(policy.dispatchPolicy).toBe('allowed');
    expect(policy.banner?.showPlay).toBe(false);
    expect(policy.banner?.showRetry).toBe(true);
    expect(policy.banner?.showDismiss).toBe(true);
  });
});
