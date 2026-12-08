import {
  chmod,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Spool, SpoolKeyError } from './spool';

const partition = { account: '123456789012', dt: '2026-12-06', hr: '09' };
let root: string;

function make(overrides: Partial<ConstructorParameters<typeof Spool>[0]> = {}) {
  return new Spool({
    dir: join(root, 'spool'),
    keyPath: join(root, 'spool.key'),
    maxBytes: 1_000_000,
    segmentBytes: 5_000_000,
    ...overrides,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'spool-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('Spool', () => {
  it('creates nothing until something is appended', async () => {
    const spool = make();
    await spool.recover();
    await spool.seal();
    expect(await spool.listSealed()).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it('round-trips lines, encrypted, with a 0600 key', async () => {
    const spool = make();
    expect(
      await spool.append(partition, 1, 'boot', ['{"cmd":"aws s3 rm s3://prod"}', '{"b":2}'])
    ).toBe(true);
    await spool.seal();
    const [segment] = await spool.listSealed();
    expect(segment).toMatchObject({ partition, firstSeq: 1, bootId: 'boot' });
    const raw = await readFile(join(root, 'spool', segment!.name));
    expect(raw.toString('utf8')).not.toContain('aws s3 rm');
    expect(await spool.read(segment!.name)).toEqual({
      lines: ['{"cmd":"aws s3 rm s3://prod"}', '{"b":2}'],
      torn: false,
    });
    expect((await stat(join(root, 'spool.key'))).mode & 0o777).toBe(0o600);
  });

  it('keeps one segment per partition and seals when it changes', async () => {
    const spool = make();
    await spool.append(partition, 1, 'b', ['a']);
    await spool.append(partition, 2, 'b', ['b']);
    await spool.append({ ...partition, hr: '10' }, 3, 'b', ['c']);
    await spool.seal();
    const segments = await spool.listSealed();
    expect(segments.map((segment) => segment.partition.hr).sort()).toEqual(['09', '10']);
    expect((await spool.read(segments.find((s) => s.partition.hr === '09')!.name)).lines).toEqual([
      'a',
      'b',
    ]);
  });

  it('skips a torn final frame and keeps the earlier ones', async () => {
    const spool = make();
    await spool.append(partition, 1, 'b', ['one']);
    await spool.append(partition, 2, 'b', ['two']);
    await spool.seal();
    const [segment] = await spool.listSealed();
    const path = join(root, 'spool', segment!.name);
    await truncate(path, (await stat(path)).size - 5);
    expect(await spool.read(segment!.name)).toEqual({ lines: ['one'], torn: true });
  });

  it('reports a wrong key and a missing key', async () => {
    const spool = make();
    await spool.append(partition, 1, 'b', ['one']);
    await spool.seal();
    const [segment] = await spool.listSealed();
    await writeFile(join(root, 'spool.key'), Buffer.alloc(32, 1));
    await expect(make().read(segment!.name)).rejects.toBeInstanceOf(SpoolKeyError);
    await rm(join(root, 'spool.key'));
    await expect(make().read(segment!.name)).rejects.toBeInstanceOf(SpoolKeyError);
  });

  it('drops the newest records at the cap', async () => {
    const spool = make({ maxBytes: 400 });
    expect(await spool.append(partition, 1, 'b', ['x'.repeat(100)])).toBe(true);
    expect(await spool.append(partition, 2, 'b', ['y'.repeat(400)])).toBe(false);
    await spool.seal();
    const [segment] = await spool.listSealed();
    expect((await spool.read(segment!.name)).lines).toEqual(['x'.repeat(100)]);
  });

  it('seals at the segment size', async () => {
    const spool = make({ segmentBytes: 200 });
    await spool.append(partition, 1, 'b', ['x'.repeat(300)]);
    expect(await spool.listSealed()).toHaveLength(1);
  });

  it('seals only a segment old enough', async () => {
    let now = 0;
    const spool = make({ now: () => now });
    await spool.append(partition, 1, 'b', ['a']);
    now = 10_000;
    await spool.seal(30_000);
    expect(await spool.listSealed()).toHaveLength(0);
    now = 40_000;
    await spool.seal(30_000);
    expect(await spool.listSealed()).toHaveLength(1);
  });

  it('seals what a crashed run left open, and counts its bytes', async () => {
    const first = make();
    await first.append(partition, 1, 'b', ['kept']);
    const second = make();
    await second.recover();
    const segments = await second.listSealed();
    expect(segments).toHaveLength(1);
    expect((await second.read(segments[0]!.name)).lines).toEqual(['kept']);
    expect((await second.stats()).bytes).toBeGreaterThan(0);
  });

  it('keeps the cap honest after a restart: the first removal counts the backlog', async () => {
    const first = make();
    await first.append(partition, 1, 'b', ['x'.repeat(100)]);
    await first.append({ ...partition, hr: '10' }, 2, 'b', ['y'.repeat(100)]);
    await first.seal();
    const used = (await first.stats()).bytes;
    const restarted = make({ maxBytes: used + 20 });
    const [oldest] = await restarted.listSealed();
    await restarted.remove(oldest!.name);
    // One segment left, so a second large frame must still not fit under the cap.
    expect(await restarted.append(partition, 3, 'b', ['z'.repeat(500)])).toBe(false);
  });

  it('starts again over a key a crash left short, when nothing is encrypted under it', async () => {
    await writeFile(join(root, 'spool.key'), Buffer.alloc(5));
    const spool = make();
    expect(await spool.append(partition, 1, 'b', ['ok'])).toBe(true);
    await spool.seal();
    const [segment] = await spool.listSealed();
    expect((await spool.read(segment!.name)).lines).toEqual(['ok']);
    expect((await stat(join(root, 'spool.key'))).size).toBe(32);
  });

  it('does not replace a short key while segments depend on it', async () => {
    const spool = make();
    await spool.append(partition, 1, 'b', ['a']);
    await spool.seal();
    await writeFile(join(root, 'spool.key'), Buffer.alloc(5));
    await expect(make().append(partition, 2, 'b', ['b'])).rejects.toBeInstanceOf(SpoolKeyError);
  });

  it('tightens a key file that others can read, and does not trust it unfixed', async () => {
    await make().append(partition, 1, 'b', ['x']);
    await chmod(join(root, 'spool.key'), 0o644);
    expect(await make().append(partition, 2, 'b', ['y'])).toBe(true);
    expect((await stat(join(root, 'spool.key'))).mode & 0o777).toBe(0o600);
  });

  it('refuses a key path that is a symbolic link, and leaves its target alone', async () => {
    const target = join(root, 'other-file');
    await writeFile(target, Buffer.alloc(32, 7), { mode: 0o644 });
    await symlink(target, join(root, 'spool.key'));
    await expect(make().append(partition, 1, 'b', ['x'])).rejects.toBeInstanceOf(SpoolKeyError);
    expect((await stat(target)).mode & 0o777).toBe(0o644);
  });

  it('purges a key that was staged and never renamed', async () => {
    await writeFile(join(root, 'spool.key.tmp'), Buffer.alloc(32));
    await make().purge();
    expect(await readdir(root)).toEqual([]);
  });

  it('removes a segment and purges everything including the key', async () => {
    const spool = make();
    await spool.append(partition, 1, 'b', ['a']);
    await spool.seal();
    const [segment] = await spool.listSealed();
    await spool.remove(segment!.name);
    expect(await spool.listSealed()).toEqual([]);
    await spool.append(partition, 2, 'b', ['b']);
    await spool.purge();
    expect(await readdir(root)).toEqual([]);
  });
});
