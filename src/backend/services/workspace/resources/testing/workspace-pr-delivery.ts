import { redObservation } from '@/shared/pr-monitoring.test-helpers';
import type { PrismaClient } from '@prisma-gen/client';

export async function seedDeliveryWorkspace(prisma: PrismaClient) {
  await prisma.workspace.deleteMany();
  await prisma.project.deleteMany();
  await prisma.project.create({
    data: { id: 'project', name: 'P', slug: 'p', repoPath: '/tmp/p', worktreeBasePath: '/tmp/w' },
  });
  for (const id of ['w', 'other']) {
    await prisma.workspace.create({
      data: {
        id,
        projectId: 'project',
        name: id,
        status: 'READY',
        prMonitoring: { create: { enabled: true } },
      },
    });
  }
  await prisma.agentSession.createMany({
    data: [
      {
        id: 'main',
        workspaceId: 'w',
        workflow: 'implement',
        provider: 'CLAUDE',
        providerSessionId: 'main-provider',
      },
      {
        id: 'dedicated',
        workspaceId: 'w',
        workspacePrId: 'p',
        workflow: 'pr-monitoring',
        provider: 'CODEX',
        providerSessionId: 'dedicated-provider',
      },
      {
        id: 'sibling',
        workspaceId: 'w',
        workspacePrId: 'p2',
        workflow: 'pr-monitoring',
        provider: 'CODEX',
        providerSessionId: 'sibling-provider',
      },
      {
        id: 'foreign',
        workspaceId: 'other',
        workflow: 'pr-monitoring',
        provider: 'CODEX',
        providerSessionId: 'foreign-provider',
      },
    ],
  });
  await prisma.workspacePR.createMany({
    data: [
      { id: 'p', workspaceId: 'w', url: redObservation.url },
      { id: 'p2', workspaceId: 'w', url: 'https://github.com/org/repo/pull/2' },
    ],
  });
  await prisma.workspacePRDedicatedSession.createMany({
    data: [
      { prId: 'p', sessionId: 'dedicated' },
      { prId: 'p2', sessionId: 'sibling' },
    ],
  });
  await prisma.workspacePRMonitoring.update({
    where: { workspaceId: 'w' },
    data: { recipientSessionId: 'main' },
  });
}
