import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectSingleWriterViolations } from '@/../scripts/check-single-writer.mjs';

describe('check-single-writer', () => {
  const tempDirs: string[] = [];
  const checkerScriptPath = path.join(process.cwd(), 'scripts/check-single-writer.mjs');
  const accessorSource = readFileSync(
    path.join(process.cwd(), 'src/backend/services/workspace/resources/workspace.accessor.ts'),
    'utf8'
  );
  const schemaSource = readFileSync(path.join(process.cwd(), 'prisma/schema.prisma'), 'utf8');

  afterEach(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  function createTempBackend(
    sourceFiles: Array<{ relPath: string; content: string }>,
    schemaContent?: string
  ): string {
    const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'single-writer-'));
    tempDirs.push(tempRoot);

    writeBackendFixtureFiles(tempRoot, { schemaContent });
    writeSourceFiles(tempRoot, sourceFiles);

    return tempRoot;
  }

  function writeBackendFixtureFiles(
    tempRoot: string,
    options: { accessorContent?: string; schemaContent?: string } = {}
  ): void {
    const accessorDir = path.join(tempRoot, 'src/backend/services/workspace/resources');
    mkdirSync(accessorDir, { recursive: true });
    writeFileSync(
      path.join(accessorDir, 'workspace.accessor.ts'),
      options.accessorContent ?? accessorSource
    );

    const prismaDir = path.join(tempRoot, 'prisma');
    mkdirSync(prismaDir, { recursive: true });
    writeFileSync(path.join(prismaDir, 'schema.prisma'), options.schemaContent ?? schemaSource);
  }

  function writeSourceFiles(
    tempRoot: string,
    sourceFiles: Array<{ relPath: string; content: string }>
  ): void {
    for (const file of sourceFiles) {
      const fullPath = path.join(tempRoot, file.relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, file.content);
    }
  }

  function runChecker(rootDir: string): { status: number | null; output: string } {
    const violations = collectSingleWriterViolations({ rootDir });
    return { status: violations.length > 0 ? 1 : 0, output: violations.join('\n') };
  }

  it('permits snapshot stamping but rejects other raw SQL prompt writers', () => {
    const rootDir = createTempBackend([
      {
        relPath: 'src/backend/lib/prompt-snapshot.ts',
        content: "db.exec('UPDATE PromptAuthority SET hold=NULL')",
      },
      {
        relPath: 'src/backend/lib/other.ts',
        content:
          "db.exec('UPDATE PromptAuthority SET hold=NULL'); db.prepare('DELETE FROM HumanSubmission').run()",
      },
    ]);
    const violations = collectSingleWriterViolations({ rootDir });
    expect(violations).toHaveLength(2);
    expect(violations.every((item) => item.includes('other.ts'))).toBe(true);
    const invalid = createTempBackend([
      {
        relPath: 'src/backend/lib/prompt-snapshot.ts',
        content:
          "db.exec('DELETE FROM PromptAuthority'); db.exec('UPDATE PromptAttempt SET outcome=NULL')",
      },
    ]);
    expect(collectSingleWriterViolations({ rootDir: invalid })).toHaveLength(2);
  });

  it.each([false, true])(
    'enforces ownership through the CLI (unauthorized: %s)',
    (unauthorized) => {
      const rootDir = createTempBackend([
        {
          relPath: unauthorized
            ? 'src/backend/services/session/service/prompt/session.service.ts'
            : 'src/backend/services/workspace/service/lifecycle/data.service.ts',
          content: unauthorized
            ? "workspaceAccessor.markHasHadSessions('ws');"
            : 'export const marker = "noop";',
        },
      ]);
      const result = spawnSync(process.execPath, [checkerScriptPath], {
        cwd: rootDir,
        encoding: 'utf8',
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(unauthorized ? 1 : 0);
      if (unauthorized) {
        expect(result.stderr).toContain('unauthorized write of workspace field "hasHadSessions"');
      }
    }
  );

  it('flags unauthorized field writes made through a wrapper mutator', () => {
    const tempRoot = createTempBackend([
      {
        relPath: 'src/backend/services/session/service/prompt/session.service.ts',
        content: `
          async function markActivity(workspaceAccessor) {
            await workspaceAccessor.markHasHadSessions('ws');
          }
        `,
      },
    ]);

    const result = runChecker(tempRoot);

    expect(result.status).toBe(1);
    expect(result.output).toContain('unauthorized write of workspace field "hasHadSessions"');
  });

  describe('owned side tables', () => {
    const otherAccessor = 'src/backend/services/workspace/resources/other.accessor.ts';
    it.each(['humanSubmission', 'promptAttempt', 'promptAuthority'])(
      'protects %s through both clients',
      (model) => {
        for (const client of ['prisma', 'tx']) {
          const rootDir = createTempBackend([
            { relPath: otherAccessor, content: `${client}.${model}.updateMany({data:{}});` },
          ]);
          expect(runChecker(rootDir).output).toContain(
            `${model} is written only by src/backend/services/session/resources/human-prompt.accessor.ts`
          );
        }
      }
    );

    it.each([
      ['call argument', 'tx.workspace.update(({ data: { prs: { create: {} } } }));'],
      ['data payload', 'tx.workspace.update({ data: { prs: { create: {} } } as const });'],
      [
        'relation operations',
        'tx.workspace.update({ data: { prs: ({ create: {} } satisfies RelationOperations) } });',
      ],
      ['delegate key', "tx['workspace'].update({ data: { prs: { create: {} } } });"],
      ['method key', "tx.workspace['update']({ data: { prs: { create: {} } } });"],
      [
        'nested operation payload',
        'tx.project.update({ data: { workspaces: { create: ({ prs: { create: {} } } as const) } } });',
      ],
    ])('checks nested writes with an inline %s', (_form, content) => {
      const rootDir = createTempBackend([{ relPath: otherAccessor, content }]);

      expect(collectSingleWriterViolations({ rootDir })).toEqual([
        `${otherAccessor}: unauthorized nested create of the workspacePR relation; workspacePR is written only by src/backend/services/workspace/resources/workspace-pr.accessor.ts`,
      ]);
    });

    it('checks direct writes with literal delegate and method keys', () => {
      const rootDir = createTempBackend([
        { relPath: otherAccessor, content: "tx['workspacePR']['update']({ data: {} });" },
      ]);

      expect(collectSingleWriterViolations({ rootDir })).toEqual([
        `${otherAccessor}: unauthorized write to workspacePR via update(); workspacePR is written only by src/backend/services/workspace/resources/workspace-pr.accessor.ts`,
      ]);
    });

    it.each([
      ['create', "{ create: { workspaceId: 'w' } }"],
      ['createMany', "{ createMany: { data: [{ workspaceId: 'w' }, { workspaceId: 'w2' }] } }"],
    ])('checks a new inbound relation from the fixture schema via %s', (operation, nested) => {
      const schemaContent = schemaSource
        .replace('model Project {', 'model Project {\n  archiveRunScripts WorkspaceRunScript[]')
        .replace(
          'model WorkspaceRunScript {',
          'model WorkspaceRunScript {\n  archiveProjectId String?\n  archiveProject Project? @relation(fields: [archiveProjectId], references: [id])'
        );
      const rootDir = createTempBackend(
        [
          {
            relPath: otherAccessor,
            content: `tx.project.update({ where: { id: 'p' }, data: { archiveRunScripts: ${nested} } });`,
          },
        ],
        schemaContent
      );

      expect(collectSingleWriterViolations({ rootDir })).toEqual([
        `${otherAccessor}: unauthorized nested ${operation} of the workspaceRunScript relation; workspaceRunScript is written only by src/backend/services/workspace/resources/workspace-run-script.accessor.ts`,
      ]);
    });

    it('resolves identical relation field names against their own parent models', () => {
      const rootDir = createTempBackend([
        {
          relPath: otherAccessor,
          content:
            "tx.workspacePR.update({ where: { id: 'p' }, data: { events: { create: {} } } });",
        },
        {
          relPath: 'src/backend/services/agent-definition/resources/agent-event.accessor.ts',
          content:
            "tx.agentConnection.update({ where: { id: 'c' }, data: { events: { create: {} } } });",
        },
      ]);
      const violations = collectSingleWriterViolations({ rootDir });

      expect(violations).toContain(
        `${otherAccessor}: unauthorized nested create of the workspacePREvent relation; workspacePREvent is written only by src/backend/services/workspace/resources/workspace-pr-event.accessor.ts`
      );
      expect(violations).toHaveLength(2);
    });

    it.each([
      ['create', `{ create: { prs: { create: {} } } }`],
      ['update envelope', `{ update: { where: { id: 'w' }, data: { prs: { create: {} } } } }`],
      ['update array', `{ update: [{ where: { id: 'w' }, data: { prs: { create: {} } } }] }`],
      [
        'upsert create arm',
        `{ upsert: { where: { id: 'w' }, create: { prs: { create: {} } }, update: {} } }`,
      ],
      [
        'upsert array update arm',
        `{ upsert: [{ where: { id: 'w' }, create: {}, update: { prs: { create: {} } } }] }`,
      ],
      [
        'connectOrCreate create arm',
        `{ connectOrCreate: { where: { id: 'w' }, create: { prs: { create: {} } } } }`,
      ],
    ])('checks side-table writes through an unowned model via %s', (_shape, nested) => {
      const rootDir = createTempBackend([
        {
          relPath: otherAccessor,
          content: `tx.project.update({ where: { id: 'p' }, data: { workspaces: ${nested} } });`,
        },
      ]);

      expect(collectSingleWriterViolations({ rootDir })).toEqual([
        `${otherAccessor}: unauthorized nested create of the workspacePR relation; workspacePR is written only by src/backend/services/workspace/resources/workspace-pr.accessor.ts`,
      ]);
    });

    it('checks nested writes in a top-level upsert create arm', () => {
      const rootDir = createTempBackend([
        {
          relPath: otherAccessor,
          content:
            "tx.workspace.upsert({ where: { id: 'w' }, create: { prs: { create: {} } }, update: {} });",
        },
      ]);

      expect(collectSingleWriterViolations({ rootDir })).toEqual([
        `${otherAccessor}: unauthorized nested create of the workspacePR relation; workspacePR is written only by src/backend/services/workspace/resources/workspace-pr.accessor.ts`,
      ]);
    });

    it.each([
      `tx.workspacePRDelivery.update({where:{id:'receipt'},data:{state:'PENDING'}});`,
      `tx.workspace.update({where:{id:'w'},data:{prDeliveries:{create:{id:'receipt'}}}});`,
      `tx.workspacePREvent.update({where:{id:'e'},data:{batch:{connect:{id:'receipt'}}}});`,
    ])('keeps frozen PR delivery writes in the delivery owner: %s', (mutation) => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `function change(tx) { ${mutation} }`,
        },
      ]);
      const result = runChecker(tempRoot);
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'workspacePRDelivery is written only by src/backend/services/workspace/resources/workspace-pr-delivery.accessor.ts'
      );
    });

    it.each([
      `tx.workspacePRDedicatedSession.upsert({ where: { prId: 'p' }, create: { prId: 'p' }, update: {} });`,
      `tx.workspacePR.update({ where: { id: 'p' }, data: { dedicatedSession: { create: { sessionId: 's' } } } });`,
      `tx.agentSession.update({ where: { id: 's' }, data: { dedicatedPRBinding: { connect: { prId: 'p' } } } });`,
    ])('keeps dedicated binding mutations exclusively in the session resource: %s', (mutation) => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `function change(tx) { ${mutation} }`,
        },
      ]);
      const result = runChecker(tempRoot);
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'workspacePRDedicatedSession is written only by src/backend/services/session/resources/pr-dedicated-session.accessor.ts'
      );
    });
    it.each([
      `tx.agentSession.create({ data: { questionResponses: { create: { toolUseId: 'tool' } } } });`,
      `tx.agentSession.update({ where: { id: 's' }, data: { questionResponses: { deleteMany: {} } } });`,
    ])('keeps nested question response writes in the session resource: %s', (mutation) => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/session/resources/other.accessor.ts',
          content: `function change(tx) { ${mutation} }`,
        },
      ]);
      const result = runChecker(tempRoot);
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'sessionQuestionResponse is written only by src/backend/services/session/resources/session-question-response.accessor.ts'
      );
    });

    it('allows the dedicated session resource to write its own mapping', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/session/resources/pr-dedicated-session.accessor.ts',
          content: `function change(tx) { tx.workspacePRDedicatedSession.upsert({ where: { prId: 'p' }, create: { prId: 'p' }, update: {} }); }`,
        },
      ]);
      expect(runChecker(tempRoot).status).toBe(0);
    });
    // These tables were split off Workspace, so the field-ownership table cannot
    // police them. dep-cruiser lets any file under services/*/resources/ import
    // prisma, so without this rule a second accessor could write them freely.
    it('rejects a WorkspacePR write from another accessor in the same directory', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function sneak(id) {
              await prisma.workspacePR.updateMany({ where: { workspaceId: id }, data: { state: 'MERGED' } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized write to workspacePR via updateMany()');
    });

    it('rejects a WorkspacePRMonitoring write from outside its accessor', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/ratchet/resources/ratchet.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function disable(id) {
              await prisma.workspacePRMonitoring.update({ where: { workspaceId: id }, data: { enabled: false } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized write to workspacePRMonitoring via update()');
    });

    // Prisma exposes nine writes per model, not seven. These two were missing
    // from SIDE_TABLE_WRITE_METHODS, which left a way to write any of the four
    // owned tables from any file -- unused today, and unpoliced.
    it.each(['createManyAndReturn', 'updateManyAndReturn'])(
      'rejects a %s write from outside the owning accessor',
      (method) => {
        const tempRoot = createTempBackend([
          {
            relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
            content: `
              import { prisma } from '@/backend/db';
              async function write() {
                return await prisma.workspaceRunScript.${method}({ data: [{ workspaceId: 'ws' }] });
              }
            `,
          },
        ]);

        const result = runChecker(tempRoot);

        expect(result.status).toBe(1);
        expect(result.output).toContain(`unauthorized write to workspaceRunScript via ${method}()`);
      }
    );

    it('allows the owning accessor its own writes', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/workspace-pr.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function write(id) {
              await prisma.workspacePR.updateMany({ where: { workspaceId: id }, data: { state: 'MERGED' } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    it('allows any file to read a side table', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function read(id) {
              return await prisma.workspacePR.findUnique({ where: { workspaceId: id } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    it('rejects a nested update of the prs relation', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function sneak(id) {
              await prisma.workspace.update({ where: { id }, data: { prs: { update: { state: 'MERGED' } } } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized nested update of the workspacePR relation');
    });

    it('rejects a nested upsert of the prMonitoring relation', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/some.orchestrator.ts',
          content: `
            async function sneak(tx, id) {
              await tx.workspace.update({ where: { id }, data: { prMonitoring: { upsert: { create: {}, update: {} } } } });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'unauthorized nested upsert of the workspacePRMonitoring relation'
      );
    });

    // Restoring a backup creates paired rows before their respective
    // accessors can reach them.
    it.each(['object', 'array'] as const)(
      'rejects nested event creation inside exempt PR creation (%s)',
      (shape) => {
        const pr =
          "{ url: 'https://github.com/org/repo/pull/1', events: { create: { kind: 'CI_FAILED' } } }";
        const tempRoot = createTempBackend([
          {
            relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
            content: `async function sneak(prisma) {
            await prisma.workspace.create({ data: { prs: { create: ${shape === 'array' ? `[${pr}]` : pr} } } });
          }`,
          },
        ]);
        const result = runChecker(tempRoot);
        expect(result.status).toBe(1);
        expect(result.output).toContain(
          'unauthorized nested create of the workspacePREvent relation'
        );
      }
    );

    it('allows nested creation of paired rows alongside a workspace', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/data-backup/data-backup.service.ts',
          content: `
            async function restore(tx, projectId) {
              await tx.workspace.create({
                data: {
                  projectId,
                  name: 'x',
                  prs: { create: { url: null } },
                  prMonitoring: { create: { enabled: true } },
                  prDiscovery: { create: {} },
                  runScript: { create: { command: 'pnpm dev' } },
                },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    // The exemption above is for creating a workspace, not for the `create` key.
    // Prisma accepts a nested `create` in an *update* payload too, and that one
    // inserts caller-chosen column values into a row the owning accessor never
    // saw -- the single write path the blanket `create` exemption used to allow.
    it('rejects a nested create of a side table in a workspace update', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/data-backup/data-backup.service.ts',
          content: `
            async function reinstate(tx, id) {
              await tx.workspace.update({
                where: { id },
                data: { runScript: { create: { status: 'RUNNING', pid: 4242 } } },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'unauthorized nested create of the workspaceRunScript relation'
      );
    });

    // The creation exemption follows the call, not the file: a file that legally
    // creates a workspace does not thereby earn a second write path.
    it('rejects a nested create in an update beside a legitimate workspace create', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/data-backup/data-backup.service.ts',
          content: `
            async function restore(tx, projectId, id) {
              await tx.workspace.create({
                data: { projectId, name: 'x', runScript: { create: { command: 'pnpm dev' } } },
              });
              await tx.workspace.update({
                where: { id },
                data: { prs: { create: { url: 'https://example.test/pr/1' } } },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized nested create of the workspacePR relation');
      expect(result.output).not.toContain('workspaceRunScript');
    });

    // The exemption is one call's own `data:` payload, not everything textually
    // inside it. An argument expression can contain an entire `workspace.update()`,
    // and that update is not creating anything.
    it('rejects a nested create in an update evaluated inside a create argument', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/data-backup/data-backup.service.ts',
          content: `
            async function restore(tx, projectId, id) {
              await tx.workspace.create({
                data: {
                  projectId,
                  name: 'x',
                  runScript: { create: { command: 'pnpm dev' } },
                  description: label(
                    await tx.workspace.update({
                      where: { id },
                      data: { prs: { create: { url: 'https://example.test/pr/1' } } },
                    })
                  ),
                },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized nested create of the workspacePR relation');
      expect(result.output).not.toContain('workspaceRunScript');
    });

    // What has to be the creation's own is the `data:` key, not the whole
    // argument: spreading other options in alongside it is still that call's
    // payload. The guard reads `data:` off the first argument, so this stays
    // exempt while a `data:` belonging to some other call does not.
    it('allows a nested create when the create argument spreads other options in', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/orchestration/data-backup/data-backup.service.ts',
          content: `
            async function restore(tx) {
              await tx.workspace.create({
                ...selectOptions(),
                data: { name: 'x', runScript: { create: { command: 'pnpm dev' } } },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    // `prs: { url: null }` under `where:` is a relation filter, not a write. The
    // PR accessor's own compare-and-swaps depend on those.
    it('allows relation filters that name a side table in a where clause', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/other.accessor.ts',
          content: `
            import { prisma } from '@/backend/db';
            async function read(id) {
              return await prisma.workspace.findMany({
                where: { id, prs: { url: null }, prMonitoring: { enabled: true } },
              });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    it('allows writes through a transaction client in the owning accessor', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/workspace-pr.accessor.ts',
          content: `
            async function write(transaction, id) {
              await transaction.workspacePR.updateMany({ where: { workspaceId: id }, data: {} });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(0);
    });

    it('rejects writes through a transaction client elsewhere', () => {
      const tempRoot = createTempBackend([
        {
          relPath: 'src/backend/services/workspace/resources/workspace.accessor.ts',
          content: `
            async function write(transaction, id) {
              await transaction.workspacePR.updateMany({ where: { workspaceId: id }, data: {} });
            }
          `,
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain('unauthorized write to workspacePR via updateMany()');
    });
  });

  it.each([
    ['resources/workspace-run-script.accessor.ts', 0],
    ['service/lifecycle/workspace-run-script.service.ts', 1],
  ] as const)('checks run-script compare-and-swap ownership in %s', (file, status) => {
    const tempRoot = createTempBackend([
      {
        relPath: `src/backend/services/workspace/${file}`,
        content: `
          import { prisma } from '@/backend/db';
          async function markRunning() {
            return prisma.workspaceRunScript.updateMany({
              where: { workspaceId: 'ws', status: 'STARTING' },
              data: { status: 'RUNNING' },
            });
          }
        `,
      },
    ]);

    const result = runChecker(tempRoot);
    expect(result.status).toBe(status);
    if (status === 1) {
      expect(result.output).toContain('unauthorized write to workspaceRunScript via updateMany()');
    }
  });

  it('checks ownership for updateMany payload mutators', () => {
    const tempRoot = createTempBackend([
      {
        relPath: 'src/backend/services/session/service/prompt/session.service.ts',
        content: `
          async function transition(workspaceAccessor) {
            await workspaceAccessor.transitionWithCas('ws', 'READY', { initRetryCount: 0 });
          }
        `,
      },
    ]);

    const result = runChecker(tempRoot);

    expect(result.status).toBe(1);
    expect(result.output).toContain('unauthorized write of workspace field "initRetryCount"');
  });

  it('analyzes this.workspaces mutator calls without crashing', () => {
    const tempRoot = createTempBackend([
      {
        relPath: 'src/backend/services/session/service/data/session.repository.ts',
        content: `
          class SessionRepository {
            workspaces;

            constructor(workspaces) {
              this.workspaces = workspaces;
            }

            async clear(workspaceId, sessionId) {
              await this.workspaces.markHasHadSessions(workspaceId);
            }
          }
        `,
      },
    ]);

    const result = runChecker(tempRoot);

    expect(result.status).toBe(1);
    expect(result.output).toContain('unauthorized write of workspace field "hasHadSessions"');
    expect(result.output).not.toContain('TypeError');
  });

  it.each(['updateMany', 'updateManyAndReturn'])(
    'fails when a new %s workspace mutator is missing checker coverage rules',
    (method) => {
      const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'single-writer-'));
      tempDirs.push(tempRoot);

      const accessorWithNewMutator = accessorSource.replace(
        '\n}\n\nexport const workspaceAccessor = new WorkspaceAccessor();\n',
        `
  async unsafeExtraMutator(id: string): Promise<void> {
    await prisma.workspace.${method}({
      where: { id },
      data: { prReviewLastCommentId: null },
    });
  }
}

export const workspaceAccessor = new WorkspaceAccessor();
`
      );

      writeBackendFixtureFiles(tempRoot, { accessorContent: accessorWithNewMutator });
      writeSourceFiles(tempRoot, [
        {
          relPath: 'src/backend/services/session/service/prompt/session.service.ts',
          content: 'export const marker = "noop";\n',
        },
      ]);

      const result = runChecker(tempRoot);

      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'workspace mutator(s) missing from checker rules: unsafeExtraMutator'
      );
    }
  );

  it('fails when a Workspace scalar field is missing ownership policy coverage', () => {
    const tempRoot = createTempBackend([
      {
        relPath: 'src/backend/services/workspace/service/lifecycle/data.service.ts',
        content: 'export const marker = "noop";\n',
      },
    ]);

    const schemaPath = path.join(tempRoot, 'prisma/schema.prisma');
    const schemaWithNewField = schemaSource.replace(
      '  // Activity tracking\n  hasHadSessions      Boolean           @default(false)',
      '  // Activity tracking\n  hasHadSessions      Boolean           @default(false)\n  uncheckedMutableField String?'
    );
    writeFileSync(schemaPath, schemaWithNewField);

    const result = runChecker(tempRoot);

    expect(result.status).toBe(1);
    expect(result.output).toContain(
      'Workspace field(s) missing ownership policy: uncheckedMutableField'
    );
  });
});
