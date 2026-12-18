import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { ACTIVITY_PROMPT_TEXT_CAP, ACTIVITY_RETENTION_DAYS } from '@/shared/activity-ledger';

const DAY = 86_400_000;
let db: IntegrationDatabase;
let ledgerModule: typeof import('./activity-ledger.service');

const facts = (creationSource = 'MANUAL') => ({
  projectId: 'project-1',
  projectName: 'Example',
  name: 'Workspace',
  creationSource,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  prFacts: [{ url: 'https://example.test/pr/1', state: 'MERGED' }],
});

function makeLedger(source = 'MANUAL', shellInputs: string[] = []) {
  const ledger = new ledgerModule.ActivityLedgerService();
  ledger.configure({
    readWorkspace: async () => facts(source),
    readShellInputs: () => shellInputs,
  });
  return ledger;
}

async function settle(handle: { chain: Promise<void> } | null) {
  // Turn-end work is deferred past the next timer; wait for it to queue its write.
  await new Promise((resolve) => setTimeout(resolve, 15));
  await handle?.chain;
}

beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.doMock('@/backend/db', () => ({ prisma: db.prisma }));
  ledgerModule = await vi.importActual('./activity-ledger.service');
}, 30_000);
afterAll(async () => {
  vi.doUnmock('@/backend/db');
  await destroyIntegrationDatabase(db);
});
beforeEach(async () => {
  await db.prisma.activityPrompt.deleteMany();
  await db.prisma.activityTurn.deleteMany();
  await db.prisma.workspaceActivity.deleteMany();
});

describe('prompt and turn recording', () => {
  it('records one row per origin segment, tagged by origin', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [
        { origin: 'HUMAN', sourceRef: 'm1', text: 'please fix the bug' },
        { origin: 'MAIL', sourceRef: 'workspace-mail-wake-1', text: 'workspace mail' },
        { origin: 'PR_EVENT', sourceRef: 'pr-event-1', text: 'PR update' },
        { origin: 'SYSTEM', sourceRef: 'sys-1', text: 'initial prompt' },
      ],
    });
    await settle(handle);
    const rows = await db.prisma.activityPrompt.findMany({ orderBy: { sourceRef: 'asc' } });
    expect(rows.map((row) => [row.origin, row.sourceRef])).toEqual(
      [
        ['HUMAN', 'm1'],
        ['PR_EVENT', 'pr-event-1'],
        ['SYSTEM', 'sys-1'],
        ['MAIL', 'workspace-mail-wake-1'],
      ].sort((a, b) => (a[1] as string).localeCompare(b[1] as string))
    );
    const turn = await db.prisma.activityTurn.findFirstOrThrow();
    expect(turn.promptIds).toHaveLength(4);
    expect(turn.endedAt).toBeNull();
  });

  it('resolves a first instruction from how the workspace was created', async () => {
    const origins: Record<string, string> = {};
    for (const source of ['MANUAL', 'CHILD_WORKSPACE', 'PERIODIC_TASK', 'EVENT_AGENT']) {
      const handle = makeLedger(source).beginTurn({
        sessionId: `s-${source}`,
        workspaceId: 'w1',
        provenance: [
          { origin: 'INITIAL_INSTRUCTION', sourceRef: `initial-${source}`, text: 'Do the thing' },
        ],
      });
      await settle(handle);
      const row = await db.prisma.activityPrompt.findFirstOrThrow({
        where: { sourceRef: `initial-${source}` },
      });
      origins[source] = `${row.origin}:${row.text}`;
    }
    expect(origins).toEqual({
      MANUAL: 'HUMAN:Do the thing',
      CHILD_WORKSPACE: 'CHILD_CONTEXT:Do the thing',
      PERIODIC_TASK: 'AUTOMATION:Do the thing',
      EVENT_AGENT: 'AUTOMATION:Do the thing',
    });
  });

  it('caps human text and keeps only a short label for other origins', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [
        { origin: 'HUMAN', sourceRef: 'big', text: 'x'.repeat(ACTIVITY_PROMPT_TEXT_CAP + 500) },
        { origin: 'MAIL', sourceRef: 'mail', text: 'y'.repeat(5000) },
      ],
    });
    await settle(handle);
    const human = await db.prisma.activityPrompt.findFirstOrThrow({ where: { sourceRef: 'big' } });
    const mail = await db.prisma.activityPrompt.findFirstOrThrow({ where: { sourceRef: 'mail' } });
    expect(human.text).toHaveLength(ACTIVITY_PROMPT_TEXT_CAP);
    expect(mail.text.length).toBeLessThanOrEqual(200);
  });

  it('writes turns idempotently and closes them with signatures, never output', async () => {
    const ledger = makeLedger('MANUAL', ['git status && pnpm check', "cat <<'EOF'\nrm -rf /\nEOF"]);
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'go' }],
      now: new Date('2026-02-01T00:00:00Z'),
    });
    ledger.noteIntervention('s1', { kind: 'APPROVAL', sig: 'git push' });
    ledger.endTurn(handle, 'COMPLETED');
    ledger.endTurn(handle, 'FAILED');
    await settle(handle);
    // The same prompt arriving again (a retry of the same queued message) changes nothing.
    const again = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'go' }],
      now: new Date('2026-02-01T00:00:00Z'),
    });
    await settle(again);
    expect(await db.prisma.activityPrompt.count()).toBe(1);
    const turns = await db.prisma.activityTurn.findMany();
    expect(turns).toHaveLength(1);
    const [turn] = turns;
    expect(turn?.outcome).toBe('COMPLETED');
    expect(turn?.commandSigs).toEqual(['git status', 'pnpm check', 'cat']);
    expect(turn?.interventions).toEqual([{ kind: 'APPROVAL', sig: 'git push' }]);
  });

  it('forgets an abandoned send so a retry can record it again', async () => {
    const ledger = makeLedger();
    const send = () =>
      ledger.beginTurn({
        sessionId: 's1',
        workspaceId: 'w1',
        provenance: [{ origin: 'HUMAN', sourceRef: 'm9', text: 'hello' }],
      });
    const first = send();
    ledger.abandonTurn(first);
    await settle(first);
    expect(await db.prisma.activityPrompt.count()).toBe(0);
    expect(await db.prisma.activityTurn.count()).toBe(0);
    const second = send();
    ledger.endTurn(second, 'COMPLETED');
    await settle(second);
    expect(await db.prisma.activityPrompt.count()).toBe(1);
  });

  it('abandoning a retry never deletes a prompt an earlier attempt recorded', async () => {
    const ledger = makeLedger();
    const send = (now: Date) =>
      ledger.beginTurn({
        sessionId: 's1',
        workspaceId: 'w1',
        provenance: [{ origin: 'HUMAN', sourceRef: 'same-message', text: 'hello' }],
        now,
      });
    const sent = send(new Date('2026-02-01T00:00:00Z'));
    ledger.endTurn(sent, 'COMPLETED');
    await settle(sent);
    // The same queued message is dispatched again and rejected as "turn already in progress".
    const rejected = send(new Date('2026-02-01T00:00:05Z'));
    ledger.abandonTurn(rejected);
    await settle(rejected);
    expect(await db.prisma.activityPrompt.count({ where: { sourceRef: 'same-message' } })).toBe(1);
    expect(await db.prisma.activityTurn.count()).toBe(1);
  });

  it('gives the running turn back its place when a second send is abandoned', async () => {
    const ledger = makeLedger();
    const running = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'a', text: 'first' }],
    });
    const rejected = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'MAIL', sourceRef: 'b', text: 'workspace mail' }],
    });
    ledger.abandonTurn(rejected);
    ledger.noteIntervention('s1', { kind: 'APPROVAL', sig: 'git push' });
    ledger.endTurn(running, 'COMPLETED');
    await Promise.all([settle(running), settle(rejected)]);
    const turn = await db.prisma.activityTurn.findFirstOrThrow();
    expect(turn.interventions).toEqual([{ kind: 'APPROVAL', sig: 'git push' }]);
  });

  it('does not bring cleared rows back from a turn that began before the clear', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'secret text' }],
    });
    await settle(handle);
    await ledger.clear();
    ledger.endTurn(handle, 'COMPLETED');
    await settle(handle);
    expect(await db.prisma.activityPrompt.count()).toBe(0);
    expect(await db.prisma.activityTurn.count()).toBe(0);
    // A turn that begins after the clear records normally.
    const next = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm2', text: 'new' }],
    });
    await settle(next);
    expect(await db.prisma.activityPrompt.count()).toBe(1);
  });

  it('records steered prompts against the running turn', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'start' }],
    });
    ledger.recordSteered({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'MAIL', sourceRef: 'mail-1', text: 'workspace mail' }],
    });
    ledger.endTurn(handle, 'COMPLETED');
    await settle(handle);
    const turn = await db.prisma.activityTurn.findFirstOrThrow();
    expect(turn.promptIds).toHaveLength(2);
  });

  it('does nothing without a workspace or provenance, and never throws', async () => {
    const ledger = makeLedger();
    expect(
      ledger.beginTurn({ sessionId: 's1', workspaceId: undefined, provenance: [] })
    ).toBeNull();
    const broken = new ledgerModule.ActivityLedgerService();
    broken.configure({
      readWorkspace: async () => {
        throw new Error('boom');
      },
      readShellInputs: () => {
        throw new Error('boom');
      },
    });
    const handle = broken.beginTurn({
      sessionId: 's2',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'x', text: 'x' }],
    });
    broken.endTurn(handle, 'FAILED');
    await expect(settle(handle)).resolves.toBeUndefined();
  });
});

describe('durability', () => {
  it('has no foreign keys, so rows outlive their workspace and session', () => {
    const schema = readFileSync('prisma/schema.prisma', 'utf8');
    for (const model of ['ActivityPrompt', 'ActivityTurn', 'WorkspaceActivity']) {
      const body = schema.match(new RegExp(`model ${model} \\{([\\s\\S]*?)\\n\\}`))?.[1] ?? '';
      expect(body).not.toBe('');
      expect(body).not.toContain('@relation');
    }
    const migration = readFileSync(
      'prisma/migrations/20261218040000_activity_ledger/migration.sql',
      'utf8'
    );
    expect(migration).not.toContain('REFERENCES');
  });

  it('keeps rows when the session or workspace they name no longer exists', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 'deleted-session',
      workspaceId: 'deleted-workspace',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'hello' }],
    });
    ledger.endTurn(handle, 'COMPLETED');
    await settle(handle);
    expect(await db.prisma.workspace.count({ where: { id: 'deleted-workspace' } })).toBe(0);
    expect(
      await db.prisma.activityPrompt.count({ where: { workspaceId: 'deleted-workspace' } })
    ).toBe(1);
    expect(await db.prisma.activityTurn.count({ where: { sessionId: 'deleted-session' } })).toBe(1);
  });
});

describe('snapshot and finalization', () => {
  it('refreshes the snapshot until finalized, then the first finalization wins', async () => {
    const ledger = makeLedger();
    await ledger.snapshotWorkspace('w1');
    const snapshot = await db.prisma.workspaceActivity.findUniqueOrThrow({
      where: { workspaceId: 'w1' },
    });
    // A failed archive leaves nothing claiming the workspace was archived.
    expect(snapshot.archivedAt).toBeNull();
    expect(snapshot.finalizedAt).toBeNull();
    expect(snapshot.prFacts).toEqual([{ url: 'https://example.test/pr/1', state: 'MERGED' }]);

    await ledger.snapshotWorkspace('w1');
    expect(await db.prisma.workspaceActivity.count()).toBe(1);

    await ledger.finalizeWorkspace('w1');
    const first = await db.prisma.workspaceActivity.findUniqueOrThrow({
      where: { workspaceId: 'w1' },
    });
    expect(first.archivedAt).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ledger.finalizeWorkspace('w1');
    await ledger.snapshotWorkspace('w1');
    const second = await db.prisma.workspaceActivity.findUniqueOrThrow({
      where: { workspaceId: 'w1' },
    });
    expect(second.finalizedAt?.getTime()).toBe(first.finalizedAt?.getTime());
    expect(second.archivedAt?.getTime()).toBe(first.archivedAt?.getTime());
  });

  it('never throws, and gives up waiting after the timeout', async () => {
    const failing = new ledgerModule.ActivityLedgerService();
    failing.configure({
      readWorkspace: async () => {
        throw new Error('db down');
      },
      readShellInputs: () => [],
    });
    await expect(failing.snapshotWorkspace('w1')).resolves.toBeUndefined();
    await expect(failing.finalizeWorkspace('w1')).resolves.toBeUndefined();

    const hanging = new ledgerModule.ActivityLedgerService();
    hanging.configure({
      readWorkspace: () => new Promise(() => undefined),
      readShellInputs: () => [],
    });
    const started = Date.now();
    await hanging.finalizeWorkspace('w1', 50);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('retention and clearing', () => {
  it('prunes rows past the retention period and keeps newer ones', async () => {
    const ledger = makeLedger();
    const now = new Date('2026-12-18T00:00:00Z');
    const old = new Date(now.getTime() - (ACTIVITY_RETENTION_DAYS + 1) * DAY);
    const recent = new Date(now.getTime() - (ACTIVITY_RETENTION_DAYS - 1) * DAY);
    for (const [ref, at] of [
      ['old', old],
      ['recent', recent],
    ] as const) {
      await db.prisma.activityPrompt.create({
        data: {
          sessionId: 's',
          workspaceId: 'w',
          projectId: 'p',
          origin: 'HUMAN',
          sourceRef: ref,
          text: ref,
          createdAt: at,
        },
      });
      await db.prisma.activityTurn.create({
        data: {
          sessionId: ref,
          workspaceId: 'w',
          projectId: 'p',
          promptIds: [],
          startedAt: at,
          interventions: [],
          commandSigs: [],
          touchedDirs: [],
          extractorVersion: 1,
        },
      });
      await db.prisma.workspaceActivity.create({
        data: {
          workspaceId: ref,
          projectId: 'p',
          projectName: 'P',
          name: ref,
          creationSource: 'MANUAL',
          createdAt: at,
          archivedAt: at,
          prFacts: [],
        },
      });
    }
    const removed = await ledger.prune(now);
    expect(removed).toEqual({ prompts: 1, turns: 1, workspaces: 1 });
    expect((await db.prisma.activityPrompt.findMany()).map((row) => row.sourceRef)).toEqual([
      'recent',
    ]);
  });

  it('clears every ledger row', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'hi' }],
    });
    ledger.endTurn(handle, 'COMPLETED');
    await settle(handle);
    await ledger.snapshotWorkspace('w1');
    const removed = await ledger.clear();
    expect(removed).toEqual({ prompts: 1, turns: 1, workspaces: 1 });
    expect(await db.prisma.activityPrompt.count()).toBe(0);
    expect(await db.prisma.activityTurn.count()).toBe(0);
    // Only the marker of when it was cleared remains.
    expect((await db.prisma.workspaceActivity.findMany()).map((r) => r.workspaceId)).toEqual([
      'activity-ledger:cleared',
    ]);
  });
});

describe('drain', () => {
  it('waits for queued writes so shutdown does not lose the last prompt', async () => {
    const ledger = makeLedger();
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'last', text: 'last prompt' }],
    });
    ledger.endTurn(handle, 'COMPLETED');
    await ledger.drain();
    expect(await db.prisma.activityPrompt.count({ where: { sourceRef: 'last' } })).toBe(1);
    expect((await db.prisma.activityTurn.findFirstOrThrow()).outcome).toBe('COMPLETED');
  });
});

describe('deleted workspaces', () => {
  it('snapshots identity and PR facts inside the delete, without archivedAt', async () => {
    const ledger = makeLedger();
    await db.prisma.$transaction((tx) =>
      ledger.snapshotDeletedWorkspace(tx, {
        workspaceId: 'gone',
        projectId: 'p1',
        projectName: 'Example',
        name: 'Never archived',
        creationSource: 'MANUAL',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        prs: [{ url: 'https://example.test/pr/9', state: 'OPEN' }],
      })
    );
    const row = await db.prisma.workspaceActivity.findUniqueOrThrow({
      where: { workspaceId: 'gone' },
    });
    expect(row.archivedAt).toBeNull();
    expect(row.name).toBe('Never archived');
    expect(row.prFacts).toEqual([{ url: 'https://example.test/pr/9', state: 'OPEN' }]);
  });

  it('never fails the delete when the snapshot cannot be written', async () => {
    const ledger = makeLedger();
    const broken = {
      workspaceActivity: {
        updateMany: () => Promise.reject(new Error('disk full')),
        findUnique: () => Promise.reject(new Error('disk full')),
      },
    };
    await expect(
      ledger.snapshotDeletedWorkspace(broken as never, {
        workspaceId: 'gone',
        projectId: 'p1',
        projectName: 'Example',
        name: 'n',
        creationSource: 'MANUAL',
        createdAt: new Date(),
        prs: [],
      })
    ).resolves.toBeUndefined();
  });

  it('gives two prompts of one session sharing a message id one row, and other sessions their own', async () => {
    const ledger = makeLedger();
    for (const sessionId of ['s1', 's1', 's2']) {
      const handle = ledger.beginTurn({
        sessionId,
        workspaceId: 'w1',
        provenance: [{ origin: 'HUMAN', sourceRef: 'shared-id', text: 'hi' }],
        now: new Date('2026-03-01T00:00:00Z'),
      });
      await settle(handle);
    }
    expect(await db.prisma.activityPrompt.count()).toBe(2);
  });

  it('starts consecutive turns of one session at distinct times', async () => {
    const ledger = makeLedger();
    const send = (ref: string) =>
      ledger.beginTurn({
        sessionId: 's1',
        workspaceId: 'w1',
        provenance: [{ origin: 'HUMAN', sourceRef: ref, text: ref }],
      });
    const a = send('a');
    const b = send('b');
    expect(a?.startedAt.getTime()).toBeLessThan(b?.startedAt.getTime() ?? 0);
    await settle(a);
    await settle(b);
    expect(await db.prisma.activityTurn.count()).toBe(2);
  });
});

describe('review follow-ups', () => {
  it('reads the transcript only after the timer that dispatches the next message', async () => {
    const order: string[] = [];
    const ledger = new ledgerModule.ActivityLedgerService();
    ledger.configure({
      readWorkspace: async () => facts(),
      readShellInputs: () => {
        order.push('transcript');
        return [];
      },
    });
    const handle = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'm1', text: 'go' }],
    });
    ledger.endTurn(handle, 'COMPLETED');
    setTimeout(() => order.push('dispatch-next'), 0);
    await ledger.drain();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(order).toEqual(['dispatch-next', 'transcript']);
  });

  it('does not let a snapshot in flight during clear land afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ledger = new ledgerModule.ActivityLedgerService();
    ledger.configure({
      readWorkspace: async () => {
        await gate;
        return facts();
      },
      readShellInputs: () => [],
    });
    const snapshot = ledger.snapshotWorkspace('w1', 5000);
    const clearing = ledger.clear();
    release();
    await Promise.all([snapshot, clearing]);
    expect(await db.prisma.workspaceActivity.count({ where: { workspaceId: 'w1' } })).toBe(0);
  });

  it('keeps a deleted workspace snapshot by its end time, not its age', async () => {
    const ledger = makeLedger();
    await db.prisma.$transaction((tx) =>
      ledger.snapshotDeletedWorkspace(tx, {
        workspaceId: 'old-but-just-deleted',
        projectId: 'p1',
        projectName: 'Example',
        name: 'n',
        creationSource: 'MANUAL',
        createdAt: new Date('2025-01-01T00:00:00Z'),
        prs: [],
      })
    );
    await db.prisma.workspaceActivity.create({
      data: {
        workspaceId: 'long-dead',
        projectId: 'p1',
        projectName: 'P',
        name: 'n',
        creationSource: 'MANUAL',
        createdAt: new Date('2025-01-01T00:00:00Z'),
        endedAt: new Date('2025-06-01T00:00:00Z'),
        prFacts: [],
      },
    });
    await ledger.prune(new Date());
    const left = (await db.prisma.workspaceActivity.findMany()).map((row) => row.workspaceId);
    expect(left).toEqual(['old-but-just-deleted']);
  });

  it('moves a prompt steered during an abandoned attempt onto the running turn', async () => {
    const ledger = makeLedger();
    const running = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'a', text: 'first' }],
    });
    await settle(running);
    const doomed = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'b', text: 'retry' }],
    });
    ledger.recordSteered({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'MAIL', sourceRef: 'steered', text: 'workspace mail' }],
    });
    await settle(doomed);
    ledger.abandonTurn(doomed);
    await settle(doomed);
    ledger.endTurn(running, 'COMPLETED');
    await settle(running);
    expect(await db.prisma.activityPrompt.count({ where: { sourceRef: 'steered' } })).toBe(1);
    const turn = await db.prisma.activityTurn.findFirstOrThrow();
    const steered = await db.prisma.activityPrompt.findFirstOrThrow({
      where: { sourceRef: 'steered' },
    });
    expect(turn.promptIds).toContain(steered.id);
  });

  it('uses the winner of a concurrent first insert instead of failing the turn', async () => {
    const { activityLedgerAccessor } = await vi.importActual<
      typeof import('@/backend/services/activity/resources/activity-ledger.accessor')
    >('@/backend/services/activity/resources/activity-ledger.accessor');
    const row = {
      sessionId: 's1',
      workspaceId: 'w1',
      projectId: 'p1',
      origin: 'HUMAN',
      sourceRef: 'race',
      text: 'x',
      createdAt: new Date(),
    };
    const results = await Promise.all([
      activityLedgerAccessor.recordPrompt(row),
      activityLedgerAccessor.recordPrompt(row),
    ]);
    expect(results[0].id).toBe(results[1].id);
    expect(results.filter((r) => r.inserted)).toHaveLength(1);
  });
});

describe('steered prompts and a turn that already ended', () => {
  it('rewrites an already-saved turn when a steered prompt moves onto it', async () => {
    const ledger = makeLedger();
    const running = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'a', text: 'first' }],
    });
    const doomed = ledger.beginTurn({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'HUMAN', sourceRef: 'b', text: 'retry' }],
    });
    ledger.recordSteered({
      sessionId: 's1',
      workspaceId: 'w1',
      provenance: [{ origin: 'MAIL', sourceRef: 'steered', text: 'workspace mail' }],
    });
    ledger.endTurn(running, 'COMPLETED');
    await settle(running);
    await settle(doomed);
    // The running turn is already saved; the doomed attempt is abandoned only now.
    ledger.abandonTurn(doomed);
    await ledger.drain();
    const steered = await db.prisma.activityPrompt.findFirstOrThrow({
      where: { sourceRef: 'steered' },
    });
    const turn = await db.prisma.activityTurn.findFirstOrThrow({ where: { outcome: 'COMPLETED' } });
    expect(turn.promptIds).toContain(steered.id);
  });
});

describe('clearing and the reconcile job', () => {
  it('waits for the reconcile job to stop before deleting, then restarts it', async () => {
    const { jobRunner } = await vi.importActual<
      typeof import('@/backend/services/job-runner.service')
    >('@/backend/services/job-runner.service');
    let finishRun!: () => void;
    const running = new Promise<void>((resolve) => {
      finishRun = resolve;
    });
    const calls: string[] = [];
    const stop = vi.spyOn(jobRunner, 'stop').mockImplementation(async (name) => {
      calls.push(`stop:${name}`);
      if (name === 'activity-ledger-reconcile') {
        await running;
        calls.push('run-finished');
      }
    });
    const start = vi.spyOn(jobRunner, 'start').mockImplementation((name) => {
      calls.push(`start:${name}`);
    });
    try {
      await db.prisma.activityPrompt.create({
        data: {
          sessionId: 's',
          workspaceId: 'w',
          projectId: 'p',
          origin: 'HUMAN',
          sourceRef: 'r',
          text: 't',
          createdAt: new Date(),
        },
      });
      const ledger = makeLedger();
      ledger.startMaintenance();
      calls.length = 0;
      const clearing = ledger.clear();
      await new Promise((resolve) => setTimeout(resolve, 30));
      // The run has not finished, so nothing may be deleted yet.
      expect(await db.prisma.activityPrompt.count()).toBe(1);
      expect(calls).toEqual(['stop:activity-ledger-reconcile']);
      finishRun();
      await clearing;
      expect(await db.prisma.activityPrompt.count()).toBe(0);
      expect(calls).toEqual([
        'stop:activity-ledger-reconcile',
        'run-finished',
        'start:activity-ledger-reconcile',
      ]);
    } finally {
      stop.mockRestore();
      start.mockRestore();
    }
  });
});

describe('the cleared marker', () => {
  it('is not a workspace: reads of it come back empty', async () => {
    const { activityLedgerAccessor } = await vi.importActual<
      typeof import('@/backend/services/activity/resources/activity-ledger.accessor')
    >('@/backend/services/activity/resources/activity-ledger.accessor');
    await makeLedger().clear();
    expect(await activityLedgerAccessor.clearedAt()).not.toBeNull();
    expect(
      await activityLedgerAccessor.findWorkspaceActivity('activity-ledger:cleared')
    ).toBeNull();
  });
});

describe('scanned markers and retention', () => {
  it('keeps the scanned marker of an old workspace that was read recently', async () => {
    const now = new Date('2026-12-18T00:00:00Z');
    const old = new Date('2025-01-01T00:00:00Z');
    const row = (workspaceId: string, reconstructedAt: Date | null) => ({
      workspaceId,
      projectId: 'p1',
      projectName: 'P',
      name: workspaceId,
      creationSource: 'MANUAL',
      createdAt: old,
      reconstructedAt,
      prFacts: [],
    });
    await db.prisma.workspaceActivity.create({
      data: row('read-recently', new Date('2026-12-17T00:00:00Z')),
    });
    await db.prisma.workspaceActivity.create({ data: row('never-read', null) });
    await db.prisma.workspaceActivity.create({
      data: row('read-long-ago', new Date('2025-02-01T00:00:00Z')),
    });
    await makeLedger().prune(now);
    expect((await db.prisma.workspaceActivity.findMany()).map((r) => r.workspaceId)).toEqual([
      'read-recently',
    ]);
  });
});
