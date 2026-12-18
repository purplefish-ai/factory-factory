import type { ArchiveProposal } from '@/shared/chief-of-staff-tools';

const checks = (idle: number) => [
  { condition: 'READY' as const, met: true, detail: 'Status is READY.' },
  {
    condition: 'NO_ACTIVE_WORK' as const,
    met: true,
    detail: 'No running session and nothing waiting for the user.',
  },
  {
    condition: 'PULL_REQUESTS_FINISHED' as const,
    met: true,
    detail: 'All 1 linked pull request(s) are merged or closed.',
  },
  {
    condition: 'IDLE' as const,
    met: true,
    detail: `Idle for ${idle} day(s); the threshold is 14.`,
  },
  {
    condition: 'NO_UNSAVED_WORK' as const,
    met: true,
    detail: 'Working tree is clean and every commit is on a remote. Ignored files are not kept.',
  },
];

export const archiveProposalFixture: ArchiveProposal = {
  type: 'archive_proposal',
  idleForDays: 14,
  items: [
    {
      workspaceId: 'ws-1',
      name: 'Fix login redirect',
      projectId: 'p1',
      projectName: 'Web app',
      lastActivityAt: '2026-11-01T00:00:00.000Z',
      checks: checks(40),
    },
    {
      workspaceId: 'ws-2',
      name: 'Tidy build scripts',
      projectId: 'p2',
      projectName: 'Tooling',
      lastActivityAt: '2026-11-20T00:00:00.000Z',
      checks: checks(21),
    },
  ],
  rejected: [{ workspaceId: 'ws-3', reason: 'Has uncommitted changes.' }],
};
