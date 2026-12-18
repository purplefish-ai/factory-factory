// From the repository root, run node --import tsx scripts/benchmarks/performance-audit.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import Database from 'better-sqlite3';
import { searchFilesRecursive } from '../../src/backend/lib/file-helpers.ts';
import { runMigrations } from '../../src/backend/migrate.ts';
import { configService } from '../../src/backend/services/config.service.ts';
import { createMetadataSearchService } from '../../src/backend/services/search/service/metadata-search.service.ts';
import { transcriptQueryOptions } from '../../src/client/features/subagents/use-subagent-transcript-query.ts';
import { projectClosedSessionTranscriptRows } from '../../src/client/features/workspace/closed-session-transcript-items.ts';
import { parseClosedSessionReadTranscript as parseArchive } from '../../src/shared/acp-protocol/protocol/closed-session-transcript-schema.ts';

const root = resolve(import.meta.dirname, '../..');
const metadataSearchService = createMetadataSearchService();
const warmups = 3;
const samples = 11;

async function measure(label, run) {
  const observations = [];
  for (let i = -warmups; i < samples; i++) {
    const result = await run();
    if (i >= 0) {
      observations.push(result);
    }
  }
  const medians = {};
  for (const key of Object.keys(observations[0])) {
    const values = observations.map((row) => row[key]).sort((a, b) => a - b);
    medians[key] = Number(values[Math.floor(samples / 2)].toFixed(2));
  }
  console.log({ ...label, ...medians });
}

function archiveMessage(_, order) {
  const turn = Math.floor(order / 3);
  const id = `call-${turn}`;
  const role = order % 3 === 1 ? 'user' : 'assistant';
  const block = [
    { type: 'tool_use', id, name: 'Read', input: { file_path: `src/${turn}.ts` } },
    { type: 'tool_result', tool_use_id: id, content: 'x'.repeat(512) },
    { type: 'text', text: `Read ${turn}. Next.` },
  ][order % 3];
  return {
    id: `row-${order}`,
    source: 'agent',
    timestamp: '2026-11-02T12:00:00Z',
    order,
    message: { type: role, message: { role, content: [block] } },
  };
}

async function measureArchive(length) {
  const messages = Array.from({ length }, archiveMessage);
  const file = JSON.stringify({ version: 1, metadata: { provider: 'CODEX' }, messages }, null, 2);
  await measure({ archiveRows: length, fileBytes: Buffer.byteLength(file) }, () => {
    const start = performance.now();
    const text = JSON.stringify(parseArchive(file));
    const serverDone = performance.now();
    const data = parseArchive(text);
    const parsed = performance.now();
    const rows = projectClosedSessionTranscriptRows(data.messages, data);
    const end = performance.now();
    assert.equal(rows.length, (2 * length) / 3);
    assert(rows.every((row) => row.item.kind === 'rich'));
    return {
      textBytes: Buffer.byteLength(text),
      serverMs: serverDone - start,
      parseMs: parsed - serverDone,
      groupMs: end - parsed,
      clientMs: end - serverDone,
    };
  });
}

// Same cursor direction and page size as SubagentTranscriptView. Simulate only
// the request delay. Count actual query function calls made by the installed client.
async function measureRefresh(pages) {
  const client = new QueryClient();
  let calls = 0;
  let active = 0;
  let peak = 0;
  const observer = new InfiniteQueryObserver(client, {
    queryKey: ['audit', pages],
    initialPageParam: null,
    queryFn: async ({ pageParam }) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await delay(20);
      active--;
      const end = Number(pageParam ?? 100);
      return { nextCursor: end > 10 ? String(end - 10) : null };
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  await observer.refetch({ throwOnError: true });
  for (let i = 1; i < pages; i++) {
    await observer.fetchNextPage({ throwOnError: true });
  }
  await measure({ pages }, async () => {
    calls = 0;
    peak = 0;
    const start = performance.now();
    const result = await observer.refetch({ throwOnError: true });
    const ms = performance.now() - start;
    assert.equal(result.data.pages.length, pages);
    return { calls, peak, ms };
  });
  client.clear();
}

async function measureNativeRefresh(pages) {
  const client = new QueryClient();
  let calls = 0;
  const options = transcriptQueryOptions(
    client,
    { sessionId: 'parent', subagentId: 'child' },
    async (cursor) => {
      calls++;
      await delay(20);
      const end = Number(cursor ?? 100);
      return {
        projectionBoundary: 'turn',
        historyRevision: 'stable',
        updates: [],
        nextCursor: end > 10 ? String(end - 10) : null,
      };
    }
  );
  const observer = new InfiniteQueryObserver(client, options);
  await observer.refetch({ throwOnError: true });
  for (let i = 1; i < pages; i++) {
    await observer.fetchNextPage({ throwOnError: true });
  }
  await measure({ nativePages: pages }, async () => {
    calls = 0;
    const start = performance.now();
    const result = await observer.refetch({ throwOnError: true });
    assert.equal(result.data.pages.length, pages);
    assert.equal(calls, 1);
    return { calls, ms: performance.now() - start };
  });
  client.clear();
}

async function heartbeat(input) {
  const delays = [];
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    delays.push(now - last - 10);
    last = now;
  }, 10);
  try {
    for (let i = 0; i < 100; i++) {
      if (input) {
        await metadataSearchService.search(input);
      } else {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    clearInterval(timer);
  }
  delays.sort((a, b) => a - b);
  console.log({
    heartbeat: input ?? 'idle',
    p95ExcessMs: delays[Math.ceil(delays.length * 0.95) - 1]?.toFixed(2),
  });
}

async function measureSearch(db) {
  db.exec(`INSERT INTO Project(id,name,slug,repoPath,worktreeBasePath,updatedAt)
    VALUES('p','Factory','factory','/repos/factory','/worktrees',CURRENT_TIMESTAMP)`);
  const workspace =
    db.prepare(`INSERT INTO Workspace(id,name,projectId,description,status,updatedAt)
    VALUES(?,?,'p',?,?,?)`);
  const pr = db.prepare(`INSERT INTO WorkspacePR(id,workspaceId,title,number,url)
    VALUES(?,?,'Update keyboard shortcuts',?,?)`);
  const session =
    db.prepare(`INSERT INTO AgentSession(id,name,workspaceId,workflow,provider,updatedAt)
    VALUES(?,?,?,'review','CODEX',?)`);
  const seed = db.transaction((from, to) => {
    for (let i = from; i < to; i++) {
      const id = `w${i}`;
      const dt = new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
      workspace.run(
        id,
        `Search polish ${i}`,
        'Keyboard navigation. '.repeat(6),
        i % 10 ? 'ARCHIVED' : 'READY',
        dt
      );
      pr.run(`p${i}`, id, i + 1, `https://github.com/example/repo/pull/${i + 1}`);
      for (let j = 0; j < 4; j++) {
        session.run(`s${i}-${j}`, `Accessibility review ${j}`, id, dt);
      }
    }
  });
  let count = 0;
  for (const workspaces of [100, 1000, 5000]) {
    seed(count, workspaces);
    count = workspaces;
    if (workspaces === 100) {
      const start = performance.now();
      await metadataSearchService.search({ query: '' });
      console.log({ coldSearchMs: performance.now() - start });
    }
    if (workspaces === 5000 && process.argv.includes('--heartbeat')) {
      await heartbeat();
    }
    for (const includeArchived of [false, true]) {
      for (const query of ['', 'review', 'noresultxx']) {
        if (workspaces === 5000 && process.argv.includes('--heartbeat')) {
          await heartbeat({ query, includeArchived });
        }
        await measure({ workspaces, includeArchived, query }, async () => {
          const start = performance.now();
          const rows = await metadataSearchService.search({ query, includeArchived });
          const ms = performance.now() - start;
          assert.equal(rows.length, query === 'noresultxx' ? 0 : 30);
          return { ms };
        });
      }
    }
  }
}

async function withFixture() {
  const directory = mkdtempSync(join(tmpdir(), 'ff-audit-'));
  try {
    const databasePath = join(directory, 'audit.db');
    // Keep migrations and search on the same disposable database.
    process.env.BASE_DIR = directory;
    process.env.DATABASE_PATH = databasePath;
    configService.reload();
    assert.equal(configService.getDatabasePath(), databasePath);
    runMigrations({
      databasePath,
      migrationsPath: join(root, 'prisma/migrations'),
      log: () => undefined,
    });
    const db = new Database(databasePath);
    try {
      await measureSearch(db);
    } finally {
      await metadataSearchService.stop();
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

console.log({
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  warmups,
  samples,
});
for (const length of [300, 3000, 12_000]) {
  await measureArchive(length);
}
for (const pages of [1, 5, 10]) {
  await measureRefresh(pages);
  await measureNativeRefresh(pages);
}
for (const [query, match] of [
  [''],
  ['session'],
  ['session-workflow-finalizer'],
  ['nomatch-audit-q123'],
  ['session', 'fuzzy'],
]) {
  await measure({ fileQuery: query, match }, async () => {
    const start = performance.now();
    const files = await searchFilesRecursive(root, { query, match, limit: 50 });
    return { ms: performance.now() - start, results: files.length };
  });
}
await withFixture();
