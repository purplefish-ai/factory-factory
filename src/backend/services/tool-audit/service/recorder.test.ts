import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolAuditEvent } from '@/backend/interceptors/tool-audit-observers';
import { toolAuditRecordSchema, type ToolAuditRecord } from '@/shared/tool-audit';
import { eventIdOf, type RecordEnv } from './record-builder';
import { Recorder } from './recorder';
import { Spool } from './spool';

const env: RecordEnv = {
  installationId: 'inst-1',
  bootId: 'boot-1',
  host: { hostname: 'laptop', osUser: 'jane', ffVersion: '0.5.16' },
};

const facts = (sessionId: string) =>
  Promise.resolve(
    sessionId === 's1'
      ? {
          model: 'sonnet',
          permissionPreset: 'RELAXED',
          origin: 'interactive',
          projectId: 'p1',
          branch: 'feat',
        }
      : undefined
  );

let root: string;
let spool: Spool;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'recorder-'));
  spool = new Spool({
    dir: join(root, 's'),
    keyPath: join(root, 'k'),
    maxBytes: 10_000_000,
    segmentBytes: 5_000_000,
  });
});
afterEach(() => rm(root, { recursive: true, force: true }));

function event(
  partial: Partial<ToolAuditEvent> & Pick<ToolAuditEvent, 'phase'>,
  at = '2026-12-06T09:00:00.000Z'
): ToolAuditEvent {
  return {
    toolUseId: 't1',
    toolName: 'Bash',
    kind: 'execute',
    input: { command: 'aws s3 rm s3://prod-bucket/key' },
    context: {
      sessionId: 's1',
      timestamp: new Date(at),
      workspaceId: 'w1',
      workingDir: '/repo',
      provider: 'CLAUDE',
    },
    ...partial,
  };
}

/** What was written, validated, and kept raw so a field the schema would strip is still seen. */
async function readRaw(): Promise<ToolAuditRecord[]> {
  await spool.seal();
  const records: ToolAuditRecord[] = [];
  for (const segment of await spool.listSealed()) {
    for (const line of (await spool.read(segment.name)).lines) {
      const raw: unknown = JSON.parse(line);
      toolAuditRecordSchema.parse(raw);
      records.push(raw as ToolAuditRecord);
    }
  }
  return records.sort((a, b) => a.seq - b.seq);
}

const read = readRaw;

function make(options: Partial<ConstructorParameters<typeof Recorder>[0]> = {}) {
  return new Recorder({
    env,
    spool,
    getIdentity: () => null,
    resolveSession: facts,
    ...options,
  });
}

describe('Recorder', () => {
  it('records an intent with session facts, and the command', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'intent' }));
    await recorder.close();
    const [record] = await read();
    expect(record).toMatchObject({
      phase: 'intent',
      eventId: eventIdOf('inst-1', 'boot-1', 1),
      host: { hostname: 'laptop' },
      actor: {
        provider: 'CLAUDE',
        model: 'sonnet',
        permissionPreset: 'RELAXED',
        sessionOrigin: 'interactive',
        sessionId: 's1',
      },
      scope: { projectId: 'p1', workspaceId: 'w1', branch: 'feat', cwd: '/repo' },
      tool: {
        name: 'Bash',
        kind: 'execute',
        input: { command: 'aws s3 rm s3://prod-bucket/key' },
        files: [],
      },
    });
    expect(record?.result).toBeUndefined();
  });

  it('records a success with duration and exit code, and no output', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'intent' }));
    recorder.observe(
      event(
        { phase: 'completed', result: { isError: false, status: 'completed', exitCode: 0 } },
        '2026-12-06T09:00:00.912Z'
      )
    );
    await recorder.close();
    const completed = (await read())[1];
    expect(completed?.result).toEqual({
      status: 'succeeded',
      exitCode: 0,
      signal: null,
      durationMs: 912,
      failure: null,
    });
    expect(completed?.permission).toEqual({ decision: 'none', decidedBy: null });
  });

  it.each([
    [
      'a non-zero exit',
      { isError: true, exitCode: 255 },
      'failed',
      'nonzero_exit',
      'exit code 255',
    ],
    [
      'a tool error',
      { isError: true, errorText: 'AccessDenied: nope' },
      'failed',
      'tool_error',
      'AccessDenied: nope',
    ],
  ])('records %s', async (_n, result, status, category, reason) => {
    const recorder = make();
    recorder.observe(event({ phase: 'completed', result }));
    await recorder.close();
    expect((await read())[0]?.result).toMatchObject({ status, failure: { category, reason } });
  });

  it('redacts and bounds a failure reason', async () => {
    const recorder = make();
    recorder.observe(
      event({
        phase: 'completed',
        result: { isError: true, errorText: `AKIAIOSFODNN7EXAMPLE ${'x'.repeat(900)}` },
      })
    );
    await recorder.close();
    const [record] = await read();
    expect(record?.result?.failure?.reason).toContain('[REDACTED:aws-access-key]');
    expect(record?.result?.failure?.reason?.length).toBeLessThanOrEqual(256);
    expect(record?.redactions).toBe(1);
  });

  it('records an orphaned call', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'orphaned', result: { isError: true } }));
    await recorder.close();
    expect((await read())[0]?.result).toMatchObject({
      status: 'orphaned',
      failure: { category: 'no_terminal_status' },
    });
  });

  it('mirrors a denial on the call that follows it', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'intent' }));
    recorder.observe(
      event({ phase: 'permission', permission: { decision: 'denied', decidedBy: 'user' } })
    );
    recorder.observe(event({ phase: 'completed', result: { isError: true } }));
    await recorder.close();
    const records = await read();
    expect(records[1]?.permission).toEqual({ decision: 'denied', decidedBy: 'user' });
    expect(records[2]).toMatchObject({
      permission: { decision: 'denied', decidedBy: 'user' },
      result: {
        status: 'denied',
        failure: { category: 'denied_by_user', reason: 'permission rejected by user' },
      },
    });
  });

  it('marks an automatic denial as policy', async () => {
    const recorder = make();
    recorder.observe(
      event({ phase: 'permission', permission: { decision: 'denied', decidedBy: 'automatic' } })
    );
    recorder.observe(event({ phase: 'completed', result: { isError: true } }));
    await recorder.close();
    expect((await read())[1]?.result?.failure?.category).toBe('denied_by_policy');
  });

  it('keeps a file change as path and hash only', async () => {
    const recorder = make();
    recorder.observe(
      event({
        phase: 'intent',
        toolName: 'Write',
        kind: 'edit',
        input: { file_path: '/repo/deploy.sh', content: 'aws s3 rm s3://prod' },
      })
    );
    await recorder.close();
    const [record] = await read();
    expect(record?.tool?.files).toMatchObject([{ path: '/repo/deploy.sh', op: 'edit', bytes: 19 }]);
    expect(JSON.stringify(record)).not.toContain('aws s3 rm');
  });

  it('stamps the identity known when the record was captured', async () => {
    let identity: { account: string; arn: string; userId: string } | null = null;
    const recorder = make({ getIdentity: () => identity });
    recorder.observe(event({ phase: 'intent' }));
    identity = { account: '123456789012', arn: 'arn', userId: 'u' };
    recorder.observe(event({ phase: 'intent', toolUseId: 't2' }));
    await recorder.close();
    const records = await read();
    expect(records.map((record) => record.awsIdentity?.account ?? null)).toEqual([
      null,
      '123456789012',
    ]);
    const segments = await spool.listSealed();
    expect(segments.map((segment) => segment.partition.account).sort()).toEqual([
      '123456789012',
      'unknown',
    ]);
  });

  it('writes a config and a heartbeat record with their own sequence numbers', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'intent' }));
    recorder.system('config', { config: { action: 'enabled', bucket: 'b', prefix: 'p' } });
    recorder.system('heartbeat');
    await recorder.close();
    const records = await read();
    expect(records.map((record) => [record.phase, record.seq])).toEqual([
      ['intent', 1],
      ['config', 2],
      ['heartbeat', 3],
    ]);
    expect(new Set(records.map((record) => record.eventId)).size).toBe(3);
  });

  it('drops the oldest on overflow and writes a gap record with the count', async () => {
    const losses: [string, number][] = [];
    const recorder = make({ maxQueue: 3, onLoss: (reason, count) => losses.push([reason, count]) });
    for (let i = 0; i < 5; i += 1) {
      recorder.observe(event({ phase: 'intent', toolUseId: `t${i}` }));
    }
    await recorder.close();
    const records = await read();
    expect(
      records.filter((record) => record.phase === 'intent').map((record) => record.tool?.toolUseId)
    ).toEqual(['t2', 't3', 't4']);
    expect(records.find((record) => record.phase === 'gap')?.gap).toEqual({
      dropped: 2,
      reason: 'queue_full',
    });
    expect(losses).toEqual([
      ['queue_full', 1],
      ['queue_full', 1],
    ]);
  });

  it('bounds the queue by an estimate of bytes', async () => {
    const recorder = make({ maxQueueBytes: 3000 });
    for (let i = 0; i < 10; i += 1) {
      recorder.observe(
        event({ phase: 'intent', toolUseId: `t${i}`, input: { command: 'x'.repeat(1000) } })
      );
    }
    expect(recorder.counters().queued).toBeLessThan(10);
    expect(recorder.counters().droppedTotal).toBeGreaterThan(0);
    await recorder.close();
  });

  it('reports records the spool refused', async () => {
    const full = new Spool({
      dir: join(root, 'f'),
      keyPath: join(root, 'fk'),
      maxBytes: 10,
      segmentBytes: 1000,
    });
    const onLoss = vi.fn();
    const recorder = make({ spool: full, onLoss });
    recorder.observe(event({ phase: 'intent' }));
    await recorder.close();
    expect(onLoss).toHaveBeenCalledWith('spool_full', 1);
  });

  it('does not touch the disk or wait inside observe', async () => {
    const append = vi.spyOn(spool, 'append');
    const recorder = make();
    for (let i = 0; i < 10_000; i += 1) {
      recorder.observe(event({ phase: 'intent', toolUseId: `t${i}` }));
    }
    expect(append).not.toHaveBeenCalled();
    expect(recorder.counters().queued).toBeLessThanOrEqual(5000);
    await recorder.close();
    expect(append).toHaveBeenCalled();
  });

  it('asks again after a failed or missing lookup, instead of keeping the failure', async () => {
    let calls = 0;
    const lookup = vi.fn(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error('db busy')) : facts('s1');
    });
    const recorder = make({ resolveSession: lookup });
    recorder.observe(event({ phase: 'intent', toolUseId: 'a' }));
    await recorder.drain();
    recorder.observe(event({ phase: 'intent', toolUseId: 'b' }));
    await recorder.close();
    const models = (await read())
      .filter((r) => r.phase === 'intent')
      .map((r) => r.actor?.model ?? null);
    expect(models).toEqual([null, 'sonnet']);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('keeps other sessions facts when a new session arrives at a full cache', async () => {
    const lookup = vi.fn((sessionId: string) => Promise.resolve({ model: `m-${sessionId}` }));
    const recorder = make({ resolveSession: lookup, batchSize: 1 });
    for (let i = 0; i < 5001; i += 1) {
      recorder.observe(
        event({
          phase: 'intent',
          toolUseId: `t${i}`,
          context: { sessionId: `s${i}`, timestamp: new Date() },
        })
      );
      if (i % 500 === 0) {
        await recorder.drain();
      }
    }
    await recorder.drain();
    const before = lookup.mock.calls.length;
    // The most recent session is still cached: asking for it again does not look it up.
    recorder.observe(
      event({
        phase: 'intent',
        toolUseId: 'again',
        context: { sessionId: 's5000', timestamp: new Date() },
      })
    );
    await recorder.close();
    expect(lookup.mock.calls.length).toBe(before);
  });

  it('asks again once the cached facts are old, so a changed model shows', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let model = 'sonnet';
      const recorder = make({ resolveSession: () => Promise.resolve({ model }) });
      recorder.observe(event({ phase: 'intent', toolUseId: 'a' }));
      await recorder.drain();
      model = 'opus';
      vi.setSystemTime(Date.now() + 61_000);
      recorder.observe(event({ phase: 'intent', toolUseId: 'b' }));
      await recorder.close();
      const models = (await read()).filter((r) => r.phase === 'intent').map((r) => r.actor?.model);
      expect(models).toEqual(['sonnet', 'opus']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not let a lookup that never answers hold up the drain, close or abandon', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const recorder = make({ resolveSession: () => new Promise(() => undefined) });
      recorder.observe(event({ phase: 'intent' }));
      let closed = false;
      const closing = recorder.close().then(() => {
        closed = true;
      });
      await vi.waitFor(
        async () => {
          await vi.advanceTimersByTimeAsync(1000);
          expect(closed).toBe(true);
        },
        { timeout: 4000, interval: 10 }
      );
      await closing;
      const [record] = await read();
      expect(record).toMatchObject({ phase: 'intent', actor: { model: null } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps records from different sessions that reuse a tool ID apart', async () => {
    const recorder = make();
    const at = (ms: number) => new Date(Date.parse('2026-12-06T09:00:00.000Z') + ms);
    const ctx = (sessionId: string, ms: number) => ({ sessionId, timestamp: at(ms) });
    recorder.observe(event({ phase: 'intent', toolUseId: 'same', context: ctx('a', 0) }));
    recorder.observe(event({ phase: 'intent', toolUseId: 'same', context: ctx('b', 100) }));
    recorder.observe(
      event({
        phase: 'permission',
        toolUseId: 'same',
        context: ctx('a', 150),
        permission: { decision: 'denied', decidedBy: 'user' },
      })
    );
    recorder.observe(
      event({
        phase: 'completed',
        toolUseId: 'same',
        context: ctx('a', 200),
        result: { isError: true },
      })
    );
    recorder.observe(
      event({
        phase: 'completed',
        toolUseId: 'same',
        context: ctx('b', 900),
        result: { isError: false },
      })
    );
    await recorder.close();
    const done = (await read()).filter((record) => record.phase === 'completed');
    expect(
      done.map((record) => [
        record.actor?.sessionId,
        record.result?.durationMs,
        record.result?.status,
      ])
    ).toEqual([
      ['a', 200, 'denied'],
      ['b', 800, 'succeeded'],
    ]);
  });

  it('reports each cause of loss in its own gap record', async () => {
    const recorder = make({ maxQueue: 2 });
    const hostile = event({ phase: 'intent', toolUseId: 'bad' });
    Object.defineProperty(hostile, 'input', {
      get() {
        throw new Error('unreadable');
      },
    });
    for (const id of ['t0', 't1', 't2']) {
      recorder.observe(event({ phase: 'intent', toolUseId: id }));
    }
    recorder.observe(hostile);
    await recorder.close();
    const gaps = (await read())
      .filter((record) => record.phase === 'gap')
      .map((record) => record.gap);
    expect(gaps).toEqual(
      expect.arrayContaining([
        { dropped: 2, reason: 'queue_full' },
        { dropped: 1, reason: 'record_failed' },
      ])
    );
    expect(gaps).toHaveLength(2);
  });

  it('charges for long property names: one such event alone is over the bound', async () => {
    const recorder = make({ maxQueueBytes: 6000 });
    const names = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`${'k'.repeat(900)}${i}`, 1])
    );
    for (let i = 0; i < 4; i += 1) {
      recorder.observe(event({ phase: 'intent', toolUseId: `n${i}`, input: names }));
    }
    // Counted, the names alone are about 13 KB; uncounted they would be a few hundred bytes
    // each and all four would stay queued.
    expect(recorder.counters().queued).toBe(0);
    await recorder.close();
  });

  it('charges non-ASCII text by its UTF-8 size, not its character count', async () => {
    const recorder = make({ maxQueueBytes: 6000 });
    for (let i = 0; i < 4; i += 1) {
      recorder.observe(
        event({ phase: 'intent', toolUseId: `u${i}`, input: { command: 'é'.repeat(700) } })
      );
    }
    // About 2.6 KB each as bytes, so two fit under 6 KB; counted as 700 characters all
    // four (1.2 KB each) would fit.
    expect(recorder.counters().queued).toBe(2);
    await recorder.close();
  });

  it('reports storage as healthy again after a write succeeds', async () => {
    let fail = true;
    const events: string[] = [];
    const recorder = make({
      spool: {
        append: () => (fail ? Promise.reject(new Error('EACCES')) : Promise.resolve(true)),
      } as unknown as Spool,
      onLoss: (reason) => events.push(`lost:${reason}`),
      onStored: () => events.push('stored'),
    });
    recorder.observe(event({ phase: 'intent', toolUseId: 'a' }));
    await recorder.drain();
    fail = false;
    recorder.observe(event({ phase: 'intent', toolUseId: 'b' }));
    await recorder.drain();
    expect(events).toEqual(expect.arrayContaining(['lost:write_failed', 'stored']));
  });

  it('does not call a write error a full spool', async () => {
    const losses: string[] = [];
    const recorder = make({
      spool: { append: () => Promise.reject(new Error('EACCES')) } as unknown as Spool,
      onLoss: (reason) => losses.push(reason),
    });
    recorder.observe(event({ phase: 'intent' }));
    await recorder.close();
    expect(losses).toEqual(['write_failed']);
  });

  it('records a call as failed when the provider only says failed, or a signal ended it', async () => {
    const recorder = make();
    recorder.observe(
      event({ phase: 'completed', toolUseId: 'a', result: { isError: false, status: 'failed' } })
    );
    recorder.observe(
      event({ phase: 'completed', toolUseId: 'b', result: { isError: false, signal: 'SIGKILL' } })
    );
    recorder.observe(
      event({
        phase: 'permission',
        toolUseId: 'c',
        permission: { decision: 'denied', decidedBy: 'user' },
      })
    );
    recorder.observe(event({ phase: 'completed', toolUseId: 'c', result: { isError: false } }));
    await recorder.close();
    const statuses = (await read())
      .filter((record) => record.phase === 'completed')
      .map((record) => record.result?.status);
    expect(statuses).toEqual(['failed', 'failed', 'denied']);
  });

  it('charges input it cannot count, so a huge nested input still hits the byte bound', async () => {
    const recorder = make({ maxQueueBytes: 100_000 });
    const huge = Object.fromEntries(
      Array.from({ length: 50_000 }, (_, i) => [`k${i}`, { v: 'x' }])
    );
    for (let i = 0; i < 5; i += 1) {
      recorder.observe(event({ phase: 'intent', toolUseId: `t${i}`, input: huge }));
    }
    expect(recorder.counters().queued).toBeLessThan(5);
    await recorder.close();
  });

  it('loses only the record that cannot be built, and reports it', async () => {
    const losses: [string, number][] = [];
    const recorder = make({ onLoss: (reason, count) => losses.push([reason, count]) });
    const hostile = event({ phase: 'intent', toolUseId: 'b' });
    Object.defineProperty(hostile, 'input', {
      get() {
        throw new Error('unreadable input');
      },
    });
    recorder.observe(event({ phase: 'intent', toolUseId: 'a' }));
    recorder.observe(hostile);
    recorder.observe(event({ phase: 'intent', toolUseId: 'c' }));
    await expect(recorder.close()).resolves.toBeUndefined();
    const records = await read();
    expect(
      records.filter((record) => record.phase === 'intent').map((record) => record.tool?.toolUseId)
    ).toEqual(['a', 'c']);
    expect(losses).toEqual([['record_failed', 1]]);
    expect(records.find((record) => record.phase === 'gap')?.gap).toEqual({
      dropped: 1,
      reason: 'record_failed',
    });
  });

  it('records with empty session fields when the session lookup fails, and looks each session up once', async () => {
    const lookup = vi.fn((sessionId: string) =>
      sessionId === 'bad' ? Promise.reject(new Error('db down')) : facts(sessionId)
    );
    // One record per batch, so the repeated session crosses a batch boundary.
    const recorder = make({ resolveSession: lookup, batchSize: 1 });
    recorder.observe(event({ phase: 'intent', toolUseId: 'a' }));
    recorder.observe(event({ phase: 'completed', toolUseId: 'a', result: { isError: false } }));
    recorder.observe(
      event({
        phase: 'intent',
        toolUseId: 'b',
        context: { sessionId: 'bad', timestamp: new Date() },
      })
    );
    await recorder.close();
    const records = (await read()).filter((record) => record.phase !== 'gap');
    expect(records.map((record) => record.actor?.model ?? null)).toEqual([
      'sonnet',
      'sonnet',
      null,
    ]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it('survives an input that cannot be serialised', async () => {
    const recorder = make();
    recorder.observe(event({ phase: 'intent', toolUseId: 'a', input: { n: BigInt(1) } }));
    recorder.observe(event({ phase: 'intent', toolUseId: 'b' }));
    await expect(recorder.close()).resolves.toBeUndefined();
    expect((await read()).map((record) => record.tool?.toolUseId).filter(Boolean)).toEqual(['b']);
  });

  it('counts nested input toward the byte bound', async () => {
    // Above the fixed per-event cost, below what the nested text adds up to.
    const recorder = make({ maxQueueBytes: 6000 });
    for (let i = 0; i < 10; i += 1) {
      recorder.observe(
        event({
          phase: 'intent',
          toolUseId: `t${i}`,
          input: { edits: [{ text: 'x'.repeat(2000) }] },
        })
      );
    }
    expect(recorder.counters().queued).toBeLessThan(3);
    await recorder.close();
  });

  it('ignores system records once closed', async () => {
    const recorder = make();
    await recorder.close();
    recorder.system('heartbeat');
    expect(recorder.counters().queued).toBe(0);
  });

  it('ignores events after it is closed', async () => {
    const recorder = make();
    await recorder.close();
    recorder.observe(event({ phase: 'intent' }));
    expect(recorder.counters().queued).toBe(0);
  });
});
