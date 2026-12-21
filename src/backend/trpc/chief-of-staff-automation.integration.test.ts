import type { Request } from 'express';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import { createChiefOfStaffMcpGrants } from '@/backend/lib/chief-of-staff-mcp-grant';
import { createAgentAuthoring } from '@/backend/orchestration/agents/agent-authoring.orchestrator';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { agentRouter } from './agent.trpc';
import { chiefOfStaffRouter } from './chief-of-staff.trpc';
import { createContext } from './trpc';

const db = useIntegrationDatabase();
const repository = { id: '123', name: 'example-org/example-repo', labels: ['agent'] };
const runtime = (active: () => boolean) => ({
  sessionId: 's',
  workspaceId: '',
  incarnationId: 'i',
  isActive: active,
});

let cosWorkspaceId: string;
let ordinaryWorkspaceId: string;
let targetId: string;
let otherId: string;
let archivedId: string;
let cosProjectId: string;
let active = true;
let services: Record<string, unknown>;
let authorization: string;
let foreignAuthorization: string;

function caller(auth: string | undefined) {
  return chiefOfStaffRouter.createCaller(
    createContext(unsafeCoerce<AppContext>({ services }))({
      req: unsafeCoerce<Request>({
        ip: '127.0.0.1',
        socket: { localPort: 3001 },
        headers: { host: 'localhost:3001', authorization: auth },
      }),
    })
  );
}
const agents = () =>
  agentRouter.createCaller(unsafeCoerce<never>({ appContext: unsafeCoerce({ services }) }));

async function specification() {
  const sources = await caller(authorization).listAutomationSources({ projectId: targetId });
  const github = sources.github as { connectionId: string };
  return {
    name: 'Label triage',
    instructions: 'Triage the issue.',
    triggers: [
      {
        type: 'GITHUB_ISSUE' as const,
        connectionId: github.connectionId,
        description: 'Issues with the agent label',
        config: {
          version: 1 as const,
          repositoryIds: ['123'],
          actions: ['labeled' as const],
          labels: ['agent'],
        },
      },
    ],
  };
}

beforeAll(async () => {
  const { AgentProposalService, SlackConnectionService } = await vi.importActual<
    typeof import('@/backend/services/agent-definition')
  >('@/backend/services/agent-definition');
  const project = (name: string, extra: Record<string, unknown> = {}) =>
    db.prisma.project.create({
      data: {
        name,
        slug: name.toLowerCase().replace(/\W+/g, '-'),
        repoPath: `/repos/${name}`,
        worktreeBasePath: '/worktrees',
        githubOwner: 'example-org',
        githubRepo: 'example-repo',
        ...extra,
      },
    });
  const target = await project('Target project');
  const other = await project('Other project');
  const archived = await project('Archived project', { isArchived: true });
  const cos = await project('Chief of Staff', { kind: 'CHIEF_OF_STAFF' });
  targetId = target.id;
  otherId = other.id;
  archivedId = archived.id;
  cosProjectId = cos.id;
  cosWorkspaceId = (
    await db.prisma.workspace.create({ data: { projectId: cos.id, name: 'Chief of Staff chat' } })
  ).id;
  ordinaryWorkspaceId = (
    await db.prisma.workspace.create({ data: { projectId: other.id, name: 'Ordinary chat' } })
  ).id;

  const projectManagementService = {
    findById: (id: string) => db.prisma.project.findUnique({ where: { id } }),
  };
  services = {
    configService: {
      getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
      getBackendHost: () => 'localhost',
    },
    workspaceDataService: {
      findByIdWithProject: (id: string) =>
        db.prisma.workspace.findUnique({ where: { id }, include: { project: true } }),
    },
    projectManagementService,
    slackConnectionService: new SlackConnectionService(
      { encrypt: (value) => value, decrypt: () => 'test-token' },
      () => Promise.resolve(new Response(JSON.stringify({ ok: true, channels: [] })))
    ),
    agentProposalService: new AgentProposalService(),
    githubCLIService: { getAgentRepository: () => Promise.resolve(repository) },
  };
  services.agentAuthoring = createAgentAuthoring(() => services as never);
  const grants = createChiefOfStaffMcpGrants();
  services.chiefOfStaffMcpGrants = grants;
  authorization = `Bearer ${grants.prepare({ ...runtime(() => active), workspaceId: cosWorkspaceId }).token}`;
  foreignAuthorization = `Bearer ${createChiefOfStaffMcpGrants().prepare({ ...runtime(() => true), workspaceId: cosWorkspaceId }).token}`;
}, 30_000);

describe('grant authorization', () => {
  it('rejects a missing, a foreign and a revoked grant', async () => {
    const input = { projectId: targetId };
    await expect(caller(undefined).listAutomationSources(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    await expect(caller(foreignAuthorization).listAutomationSources(input)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    const spec = await specification();
    const propose = { projectId: targetId, specification: spec };
    await expect(caller(undefined).proposeAutomation(propose)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    await expect(caller(foreignAuthorization).proposeAutomation(propose)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    active = false;
    try {
      await expect(caller(authorization).listAutomationSources(input)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
      await expect(caller(authorization).proposeAutomation(propose)).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
    } finally {
      active = true;
    }
  });
});

describe('target project rules', () => {
  it('rejects missing, archived and Chief of Staff targets for sources and proposals', async () => {
    const spec = await specification();
    for (const [projectId, code] of [
      ['missing-project', 'NOT_FOUND'],
      [archivedId, 'PRECONDITION_FAILED'],
      [cosProjectId, 'PRECONDITION_FAILED'],
    ] as const) {
      await expect(
        caller(authorization).listAutomationSources({ projectId })
      ).rejects.toMatchObject({ code });
      await expect(
        caller(authorization).proposeAutomation({ projectId, specification: spec })
      ).rejects.toMatchObject({ code });
    }
    expect(await db.prisma.agentProposal.count({ where: { targetProjectId: archivedId } })).toBe(0);
  });
});

describe('proposals for another project', () => {
  it('saves in the Chief of Staff conversation, names the target and creates a paused automation there', async () => {
    const proposal = await caller(authorization).proposeAutomation({
      projectId: targetId,
      specification: await specification(),
    });
    expect(proposal).toMatchObject({
      type: 'automation_proposal',
      workspaceId: cosWorkspaceId,
      proposalId: proposal.id,
      targetProject: { id: targetId, name: 'Target project', slug: 'target-project' },
    });
    const created = await agents().create({
      workspaceId: cosWorkspaceId,
      proposalId: proposal.id,
      revision: proposal.revision,
      specification: proposal.specification,
    });
    const agent = await db.prisma.agentDefinition.findUniqueOrThrow({
      where: { id: created.agentDefinitionId ?? '' },
    });
    expect(agent).toMatchObject({ projectId: targetId, isEnabled: false });
    expect(created.targetProject?.id).toBe(targetId);
    expect(await db.prisma.agentDefinition.count({ where: { projectId: cosProjectId } })).toBe(0);
  });

  it('revises within the same project and rejects a change of project', async () => {
    const spec = await specification();
    const first = await caller(authorization).proposeAutomation({
      projectId: targetId,
      specification: spec,
    });
    const revised = await caller(authorization).proposeAutomation({
      projectId: targetId,
      specification: { ...spec, name: 'Renamed' },
      proposalId: first.id,
      revision: first.revision,
    });
    expect(revised).toMatchObject({ revision: 2, targetProject: { id: targetId } });
    await expect(
      caller(authorization).proposeAutomation({
        projectId: otherId,
        specification: spec,
        proposalId: first.id,
        revision: revised.revision,
      })
    ).rejects.toThrow("A proposal's project cannot change");
    const stored = await db.prisma.agentProposal.findUniqueOrThrow({ where: { id: first.id } });
    expect(stored).toMatchObject({ targetProjectId: targetId, revision: 2 });
  });

  it('keeps a created automation in the target project when it is edited', async () => {
    const spec = await specification();
    const proposal = await caller(authorization).proposeAutomation({
      projectId: targetId,
      specification: spec,
    });
    const created = await agents().create({
      workspaceId: cosWorkspaceId,
      proposalId: proposal.id,
      revision: proposal.revision,
      specification: proposal.specification,
    });
    const updated = await agents().update({
      workspaceId: cosWorkspaceId,
      proposalId: proposal.id,
      revision: created.revision,
      specification: { ...created.specification, name: 'Edited' },
    });
    expect(updated.targetProject?.id).toBe(targetId);
    const agent = await db.prisma.agentDefinition.findUniqueOrThrow({
      where: { id: updated.agentDefinitionId ?? '' },
    });
    expect(agent).toMatchObject({ name: 'Edited', projectId: targetId });
  });
});

describe('proposals that outlive their conditions', () => {
  async function draft(projectId: string) {
    return caller(authorization).proposeAutomation({
      projectId,
      specification: await specification(),
    });
  }
  const create = (workspaceId: string, p: Awaited<ReturnType<typeof draft>>) =>
    agents().create({
      workspaceId,
      proposalId: p.id,
      revision: p.revision,
      specification: p.specification,
    });

  it('refuses to create once the target project is archived', async () => {
    const proposal = await draft(otherId);
    await db.prisma.project.update({ where: { id: otherId }, data: { isArchived: true } });
    try {
      await expect(create(cosWorkspaceId, proposal)).rejects.toThrow(
        'Choose an active code project.'
      );
    } finally {
      await db.prisma.project.update({ where: { id: otherId }, data: { isArchived: false } });
    }
  });

  it('refuses to create once the Chief of Staff workspace is archived', async () => {
    const proposal = await draft(targetId);
    await db.prisma.workspace.update({
      where: { id: cosWorkspaceId },
      data: { status: 'ARCHIVED' },
    });
    try {
      await expect(create(cosWorkspaceId, proposal)).rejects.toThrow(
        'Choose an active workspace and project.'
      );
    } finally {
      await db.prisma.workspace.update({ where: { id: cosWorkspaceId }, data: { status: 'NEW' } });
    }
  });

  it('is not found from an ordinary workspace, which also cannot revise it', async () => {
    const proposal = await draft(targetId);
    await expect(
      agents().getProposal({ workspaceId: ordinaryWorkspaceId, proposalId: proposal.id })
    ).rejects.toThrow('Automation proposal not found');
    await expect(create(ordinaryWorkspaceId, proposal)).rejects.toThrow(
      'Automation proposal not found'
    );
    await expect(
      agents().propose({
        workspaceId: ordinaryWorkspaceId,
        proposalId: proposal.id,
        revision: proposal.revision,
        specification: proposal.specification,
      } as never)
    ).rejects.toThrow('This proposal changed');
    await expect(
      agents().propose({
        workspaceId: cosWorkspaceId,
        proposalId: proposal.id,
        revision: proposal.revision,
        specification: proposal.specification,
      } as never)
    ).rejects.toThrow("A proposal's project cannot change");
  });
});

describe('ordinary propose_automation', () => {
  it('still targets the calling workspace project, with no named target', async () => {
    const spec = await specification();
    const proposal = await agents().propose({
      workspaceId: ordinaryWorkspaceId,
      specification: spec,
    } as never);
    expect(proposal).toMatchObject({ workspaceId: ordinaryWorkspaceId, targetProject: null });
    const created = await agents().create({
      workspaceId: ordinaryWorkspaceId,
      proposalId: proposal.id,
      revision: proposal.revision,
      specification: proposal.specification,
    });
    const agent = await db.prisma.agentDefinition.findUniqueOrThrow({
      where: { id: created.agentDefinitionId ?? '' },
    });
    expect(agent.projectId).toBe(otherId);
  });

  it('still works in the Chief of Staff project, for its own recurring work', async () => {
    const spec = await specification();
    const proposal = await agents().propose({
      workspaceId: cosWorkspaceId,
      specification: spec,
    } as never);
    expect(proposal).toMatchObject({ workspaceId: cosWorkspaceId, targetProject: null });
    await expect(agents().sources({ workspaceId: cosWorkspaceId })).resolves.toMatchObject({
      github: { repository },
      slack: { connections: [] },
    });
  });
});
