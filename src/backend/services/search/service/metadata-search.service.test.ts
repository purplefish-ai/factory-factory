import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clearIntegrationDatabase } from '@/backend/testing/integration-db';
import { useIntegrationDatabase } from '@/backend/testing/use-integration-database';

const db = useIntegrationDatabase();
let search: ReturnType<
  typeof import('@/backend/services/search/service/metadata-search.service').createMetadataSearchService
>;
beforeAll(async () => {
  const { createMetadataSearchService } = await vi.importActual<
    typeof import('@/backend/services/search/service/metadata-search.service')
  >('@/backend/services/search/service/metadata-search.service');
  search = createMetadataSearchService();
}, 30_000);
afterAll(() => search.stop());
afterEach(async () => clearIntegrationDatabase(db.prisma));

async function seed() {
  const project = await db.prisma.project.create({
    data: {
      name: 'Factory',
      slug: 'factory',
      repoPath: '/repos/factory',
      worktreeBasePath: '/worktrees',
    },
  });
  const workspace = await db.prisma.workspace.create({
    data: {
      projectId: project.id,
      name: 'Search polish',
      description: 'Keyboard navigation',
      branchName: 'feature/global-search',
      githubIssueNumber: 123,
      linearIssueIdentifier: 'ENG-456',
      status: 'READY',
    },
  });
  const session = await db.prisma.agentSession.create({
    data: {
      workspaceId: workspace.id,
      name: 'Accessibility review',
      provider: 'CODEX',
      workflow: 'review',
    },
  });
  await db.prisma.workspacePR.create({
    data: {
      workspaceId: workspace.id,
      url: 'https://github.com/org/repo/pull/789',
      number: 789,
      title: 'Omnibox support',
    },
  });
  return { project, workspace, session };
}

describe('metadata search', () => {
  it('finds work by its generated summary and returns a matching snippet', async () => {
    const { workspace } = await seed();
    await db.prisma.workspaceMetadata.create({
      data: {
        workspaceId: workspace.id,
        requestId: 'r',
        summary: 'Investigating expired authentication cookies.',
        sidebarSummary: 'Investigating cookies',
        generatedAt: new Date(),
      },
    });
    const results = await search.search({ query: 'expired authentication' });
    expect(results.map((result) => result.id)).toEqual([workspace.id]);
    expect(results[0]?.matchSnippet).toContain('expired authentication cookies');
  });
  it('uses complete legacy SQLite timestamps for recency before limiting', async () => {
    const { project } = await seed();
    const old = await db.prisma.workspace.create({
      data: { projectId: project.id, name: 'Old result' },
    });
    const recent = await db.prisma.workspace.create({
      data: { projectId: project.id, name: 'Recent result' },
    });
    await db.prisma
      .$executeRaw`UPDATE Workspace SET updatedAt = '2026-01-01 10:00:00' WHERE id = ${old.id}`;
    await db.prisma
      .$executeRaw`UPDATE Workspace SET updatedAt = '2026-10-28 10:00:00' WHERE id = ${recent.id}`;
    expect((await search.search({ query: 'result', limit: 1 })).map((r) => r.id)).toEqual([
      recent.id,
    ]);
  });

  it('filters Unicode in the database and bounds returned candidates before hydration', async () => {
    const { project } = await seed();
    await db.prisma.workspace.createMany({
      data: Array.from({ length: 60 }, (_, i) => ({ projectId: project.id, name: `Цель ${i}` })),
    });
    const target = await db.prisma.workspace.create({
      data: { projectId: project.id, name: 'Цель' },
    });
    const { MetadataSearchAccessor } = await vi.importActual<
      typeof import('@/backend/services/search/resources/metadata-search.accessor')
    >('@/backend/services/search/resources/metadata-search.accessor');
    const metadataSearchAccessor = new MetadataSearchAccessor();
    const candidates = await metadataSearchAccessor.search({
      query: 'цель',
      includeArchived: false,
      limit: 1,
    });
    await metadataSearchAccessor.stop();
    expect(candidates.map((r) => r.id)).toEqual([target.id]);
  });

  it('keeps snippet edges well formed when the window splits emoji', async () => {
    const { workspace } = await seed();
    await db.prisma.workspace.update({
      where: { id: workspace.id },
      data: { description: `😀${'a'.repeat(39)}needle${'b'.repeat(133)}😀tail` },
    });
    const [result] = await search.search({ query: 'needle' });
    expect(result?.matchSnippet).toBe(`…${'a'.repeat(39)}needle${'b'.repeat(133)}…`);
  });

  it('excludes issue and PR URL boilerplate and exposes the matched metadata snippet', async () => {
    const { workspace } = await seed();
    expect(await search.search({ query: 'github' })).toEqual([]);
    expect(await search.search({ query: 'pull' })).toEqual([]);
    expect(await search.search({ query: 'omnibox' })).toEqual([
      expect.objectContaining({
        id: workspace.id,
        matchSnippet: expect.stringContaining('Omnibox'),
      }),
    ]);
    expect(await search.search({ query: 'keyboard' })).toEqual([
      expect.objectContaining({
        id: workspace.id,
        matchSnippet: expect.stringContaining('Keyboard'),
      }),
    ]);
  });

  it('finds workspaces by pasted PR and source issue URLs', async () => {
    const { workspace } = await seed();
    await db.prisma.workspace.update({
      where: { id: workspace.id },
      data: {
        githubIssueUrl: 'https://github.com/org/repo/issues/123',
        linearIssueUrl: 'https://linear.app/team/issue/ENG-456/search-polish',
      },
    });
    for (const query of [
      'https://github.com/org/repo/pull/789',
      'https://github.com/org/repo/issues/123',
      'https://linear.app/team/issue/ENG-456/search-polish',
    ]) {
      expect(await search.search({ query })).toEqual([
        expect.objectContaining({ id: workspace.id }),
      ]);
    }
    const [result] = await search.search({ query: 'search polish' });
    expect(result?.subtitle).toContain('Issue #123');
    expect(result?.subtitle).toContain('PR #789');
  });

  it('excludes detached PRs from workspace matches', async () => {
    const { workspace } = await seed();
    await db.prisma.workspacePR.updateMany({
      where: { workspaceId: workspace.id },
      data: { detachedAt: new Date() },
    });
    for (const query of ['#789', 'https://github.com/org/repo/pull/789']) {
      expect(await search.search({ query })).toEqual([]);
    }
  });

  it('matches decomposed Unicode names and query terms', async () => {
    const { project } = await seed();
    const workspace = await db.prisma.workspace.create({
      data: { projectId: project.id, name: 'E\u0301clair' },
    });
    expect(await search.search({ query: 'éclair' })).toEqual([
      expect.objectContaining({ id: workspace.id }),
    ]);
    expect(await search.search({ query: 'e\u0301clair' })).toEqual([
      expect.objectContaining({ id: workspace.id }),
    ]);
  });
  it.each(['Éclair', 'ПРОЕКТ', 'ΑΘΗΝΑ'])(
    'matches Unicode names case-insensitively and ranks exact names first: %s',
    async (name) => {
      const { project } = await seed();
      await db.prisma.workspace.createMany({
        data: [
          { projectId: project.id, name: `${name} extra` },
          { projectId: project.id, name },
        ],
      });
      expect((await search.search({ query: name.toLowerCase() })).map((r) => r.title)).toEqual([
        name,
        `${name} extra`,
      ]);
    }
  );
  it('finds projects and named conversations with precise navigation identities', async () => {
    const { project, workspace, session } = await seed();
    expect(await search.search({ query: 'factory' })).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'project', id: project.id, projectSlug: 'factory' }),
      ])
    );
    expect(await search.search({ query: 'ACCESSIBILITY' })).toEqual([
      expect.objectContaining({
        kind: 'session',
        id: session.id,
        workspaceId: workspace.id,
        sessionId: session.id,
      }),
    ]);
  });

  it.each(['keyboard', 'global-search', '#123', 'ENG-456', 'omnibox', '#789'])(
    'matches workspace metadata: %s',
    async (query) => {
      const { workspace } = await seed();
      expect(await search.search({ query })).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'workspace', id: workspace.id })])
      );
    }
  );

  it('matches all words across fields and normalizes whitespace', async () => {
    const { workspace } = await seed();
    expect(await search.search({ query: '  search   keyboard  ' })).toEqual([
      expect.objectContaining({ kind: 'workspace', id: workspace.id }),
    ]);
    expect(await search.search({ query: 'search nonexistent' })).toEqual([]);
  });

  it('ranks exact names before newer partial or metadata matches', async () => {
    const { project } = await seed();
    for (const [index, name] of ['target', 'target extra', 'Other'].entries()) {
      await db.prisma.workspace.create({
        data: {
          projectId: project.id,
          name,
          description: 'target',
          updatedAt: new Date(2026, 0, index + 1),
        },
      });
    }
    expect((await search.search({ query: 'target' })).map((r) => r.title)).toEqual([
      'target',
      'target extra',
      'Other',
    ]);
  });

  it('hides archived workspaces and projects unless explicitly included', async () => {
    const { project, workspace } = await seed();
    await db.prisma.workspace.update({ where: { id: workspace.id }, data: { status: 'ARCHIVED' } });
    expect(await search.search({ query: 'search' })).toEqual([]);
    expect(await search.search({ query: 'accessibility' })).toEqual([]);
    expect(await search.search({ query: 'search', includeArchived: true })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: workspace.id, archived: true })])
    );
    await db.prisma.project.update({ where: { id: project.id }, data: { isArchived: true } });
    expect(await search.search({ query: '' })).toEqual([]);
    expect(await search.search({ query: 'factory', includeArchived: true })).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: project.id, archived: true })])
    );
  });

  it('treats wildcard and SQL characters literally', async () => {
    await seed();
    for (const query of ['%', '_', "' OR 1=1 --", '"', '*']) {
      expect(await search.search({ query })).toEqual([]);
    }
  });

  it('returns recent results for empty input, with stable limits', async () => {
    const { project } = await seed();
    await db.prisma.workspace.create({
      data: {
        projectId: project.id,
        name: 'Most recent',
        updatedAt: new Date(2099, 0, 1),
      },
    });
    expect(await search.search({ query: ' ', limit: 1 })).toEqual([
      expect.objectContaining({ title: 'Most recent' }),
    ]);
  });

  it.each([1, 30, 50])(
    'hydrates only eligible recent records including PR references at limit %i',
    async (limit) => {
      const { workspace, project, session } = await seed();
      await db.prisma.workspacePR.create({
        data: {
          workspaceId: workspace.id,
          url: 'https://github.com/example/repo/pull/5',
          number: 5,
          detachedAt: new Date(),
        },
      });
      await db.prisma.agentSession.create({
        data: { workspaceId: workspace.id, name: '   ', provider: 'CODEX', workflow: 'review' },
      });
      const archived = await db.prisma.project.create({
        data: {
          name: 'Other',
          slug: 'other',
          repoPath: '/other',
          worktreeBasePath: '/trees',
          isArchived: true,
          updatedAt: new Date('2100-01-01T00:00:00Z'),
        },
      });
      await db.prisma.$executeRaw`UPDATE Workspace SET updatedAt = '2099-01-01 00:00:00'`;
      await db.prisma.$executeRaw`UPDATE AgentSession SET updatedAt = '2099-01-01T00:00:00.000Z'`;
      await db.prisma
        .$executeRaw`UPDATE Project SET updatedAt = 4070908800000 WHERE id = ${project.id}`;
      const common = { archived: false, matchSnippet: null, projectSlug: 'factory' };
      const results = [
        {
          ...common,
          id: project.id,
          kind: 'project',
          title: project.name,
          subtitle: project.repoPath,
          workspaceId: null,
          sessionId: null,
        },
        {
          ...common,
          id: session.id,
          kind: 'session',
          title: session.name,
          subtitle: 'Factory · Search polish',
          workspaceId: workspace.id,
          sessionId: session.id,
        },
        {
          ...common,
          id: workspace.id,
          kind: 'workspace',
          title: workspace.name,
          subtitle: 'Factory · feature/global-search · ENG-456 · Issue #123 · PR #789',
          workspaceId: workspace.id,
          sessionId: null,
        },
      ];
      expect(await search.search({ query: '   ', limit })).toEqual(results.slice(0, limit));
      expect(await search.search({ query: '', includeArchived: true, limit })).toEqual(
        [
          {
            archived: true,
            matchSnippet: null,
            projectSlug: archived.slug,
            id: archived.id,
            kind: 'project',
            title: archived.name,
            subtitle: archived.repoPath,
            workspaceId: null,
            sessionId: null,
          },
          ...results,
        ].slice(0, limit)
      );
    }
  );

  it('isolates concurrent viewers from cancelled active and queued jobs', async () => {
    const { workspace } = await seed();
    const first = new AbortController();
    const second = new AbortController();
    const active = search.search({ query: 'factory' }, first.signal);
    const queued = search.search({ query: 'accessibility' }, second.signal);
    const next = search.search({ query: 'keyboard' });
    first.abort();
    second.abort();
    await expect(active).rejects.toMatchObject({ name: 'AbortError' });
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect((await next).map((row) => row.id)).toEqual([workspace.id]);
  });

  it('bounds pending work and rejects outstanding and future jobs on shutdown', async () => {
    const { createMetadataSearchService } = await vi.importActual<
      typeof import('@/backend/services/search/service/metadata-search.service')
    >('@/backend/services/search/service/metadata-search.service');
    const service = createMetadataSearchService();
    const all = Promise.allSettled(Array.from({ length: 33 }, () => service.search({ query: '' })));
    await expect(service.search({ query: 'overflow' })).rejects.toThrow('queue is full');
    await service.stop();
    expect((await all).every((result) => result.status === 'rejected')).toBe(true);
    await expect(service.search({ query: '' })).rejects.toThrow('stopped');
  });

  it('recovers from a failed SQLite read without poisoning the next request', async () => {
    await seed();
    await db.prisma.$executeRaw`UPDATE Workspace SET updatedAt = 'invalid'`;
    await expect(search.search({ query: '' })).rejects.toThrow('Invalid search timestamp');
    await db.prisma.$executeRaw`UPDATE Workspace SET updatedAt = CURRENT_TIMESTAMP`;
    expect(await search.search({ query: '' })).toHaveLength(3);
  });
});
