import { beforeAll, expect, it, vi } from 'vitest';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { workspaceDetailReadAccessor } from './workspace-detail-read.accessor';
import { workspaceAccessor } from './workspace.accessor';

const db = useIntegrationDatabase();
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

// A ~360 KB base64 image, the size of one attachment on a live workspace.
const attachmentData = 'A'.repeat(360 * 1024);

beforeAll(async () => {
  await db.prisma.project.create({
    data: {
      id: 'p',
      name: 'P',
      slug: 'p',
      repoPath: '/tmp/p',
      worktreeBasePath: '/tmp/w',
      defaultBranch: 'trunk',
      startupScriptCommand: 'pnpm install',
    },
  });
  await db.prisma.workspace.create({
    data: {
      id: 'w',
      projectId: 'p',
      name: 'Attachments',
      status: 'READY',
      worktreePath: '/tmp/w/attachments',
      initOutput: 'installing...\n'.repeat(1000),
      creationMetadata: {
        initialPrompt: 'Describe this screenshot',
        initialAttachments: [
          { id: 'a', name: 'shot.png', type: 'image/png', size: 1, data: attachmentData },
        ],
      },
      agentSessions: {
        create: {
          id: 's',
          workflow: 'implement',
          provider: 'CLAUDE',
          providerMetadata: { configSnapshot: { blob: 'x'.repeat(4096) } },
        },
      },
    },
  });
}, 30_000);

it('reads workspace detail without creation metadata, init output or provider metadata', async () => {
  const full = await db.prisma.workspace.findUnique({ where: { id: 'w' } });
  const narrow = await workspaceAccessor.findById('w');
  const detail = await workspaceDetailReadAccessor.findDetailById('w');

  expect(detail).toMatchObject({
    id: 'w',
    name: 'Attachments',
    worktreePath: '/tmp/w/attachments',
    initialPrompt: 'Describe this screenshot',
    agentSessions: [expect.objectContaining({ id: 's', workflow: 'implement' })],
  });
  expect(detail).not.toHaveProperty('creationMetadata');
  expect(detail).not.toHaveProperty('initOutput');
  expect(detail?.agentSessions[0]).not.toHaveProperty('providerMetadata');

  // Detail is the narrow server read plus the initial prompt.
  const { initialPrompt: _initialPrompt, ...detailRest } = detail!;
  expect(detailRest).toEqual(narrow);

  const fullBytes = JSON.stringify(full).length;
  const detailBytes = JSON.stringify(detail).length;
  expect(fullBytes).toBeGreaterThan(360 * 1024);
  expect(detailBytes).toBeLessThan(16 * 1024);
});

it('reads no initial prompt from metadata without one', async () => {
  await db.prisma.workspace.create({
    data: { id: 'bare', projectId: 'p', name: 'Bare', creationMetadata: { initialPrompt: 7 } },
  });
  await expect(workspaceDetailReadAccessor.findDetailById('bare')).resolves.toMatchObject({
    initialPrompt: null,
  });
  await expect(workspaceDetailReadAccessor.findDetailById('missing')).resolves.toBeNull();
});

it('reads the narrow worktree context and init status', async () => {
  await expect(workspaceDetailReadAccessor.findWorktreeContext('w')).resolves.toEqual({
    id: 'w',
    worktreePath: '/tmp/w/attachments',
    project: { defaultBranch: 'trunk' },
  });
  await expect(workspaceDetailReadAccessor.findWorktreeContext('missing')).resolves.toBeNull();

  const status = await workspaceDetailReadAccessor.findInitStatus('w');
  expect(status).toMatchObject({
    id: 'w',
    projectId: 'p',
    status: 'READY',
    worktreePath: '/tmp/w/attachments',
    initOutput: 'installing...\n'.repeat(1000),
    initRetryCount: 0,
  });
  expect(status).not.toHaveProperty('creationMetadata');
  expect(status).not.toHaveProperty('project');
  await expect(workspaceDetailReadAccessor.findInitStatus('missing')).resolves.toBeNull();
});

it('reads only the linked Linear issue ID and owning project issue configuration', async () => {
  const issueTrackerConfig = {
    linear: { apiKey: 'encrypted-key', teamId: 'team-1', teamName: 'Core', viewerName: 'Alice' },
  };
  await db.prisma.project.update({ where: { id: 'p' }, data: { issueTrackerConfig } });
  await db.prisma.workspace.update({ where: { id: 'w' }, data: { linearIssueId: 'issue-1' } });

  await expect(workspaceDetailReadAccessor.findLinkedLinearIssueContext('w')).resolves.toEqual({
    linearIssueId: 'issue-1',
    project: { issueTrackerConfig },
  });
  await expect(
    workspaceDetailReadAccessor.findLinkedLinearIssueContext('missing')
  ).resolves.toBeNull();
});

it('reads only the workspace and repository context needed for PR recovery', async () => {
  await expect(workspaceDetailReadAccessor.findPRRecoveryContext('w')).resolves.toEqual({
    status: 'READY',
    worktreePath: '/tmp/w/attachments',
    project: { repoPath: '/tmp/p', githubOwner: null, githubRepo: null },
  });
});
