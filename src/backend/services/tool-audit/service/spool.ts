/**
 * The on-disk queue between the recorder and the uploader.
 *
 * A segment is a file of AES-256-GCM frames, each `[u32 length][iv][ciphertext][tag]`
 * holding a batch of NDJSON lines, so an append is one write and a torn final
 * frame is detected and skipped. The key is a dedicated 0600 file created the
 * first time something is appended, never at construction, so a feature that was
 * never enabled leaves nothing on disk.
 *
 * Segments are named for their partition, so every row in one matches the
 * object key it is uploaded under: `{account}~{dt}~{hr}~{firstSeq}-{bootId}.seg`,
 * with a `.open` suffix while it is being written. Calls are serialised, so
 * the drain and the uploader never touch a segment at once.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
  appendFile,
} from 'node:fs/promises';
import { join } from 'node:path';

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export interface SegmentPartition {
  account: string;
  /** UTC date, `YYYY-MM-DD`. */
  dt: string;
  /** UTC hour, `HH`. */
  hr: string;
}

export interface SealedSegment {
  name: string;
  bytes: number;
  mtimeMs: number;
  partition: SegmentPartition;
  firstSeq: number;
  bootId: string;
}

export class SpoolKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpoolKeyError';
  }
}

export interface SpoolOptions {
  dir: string;
  keyPath: string;
  maxBytes: number;
  segmentBytes: number;
  now?: () => number;
}

interface OpenSegment {
  name: string;
  partition: SegmentPartition;
  bytes: number;
  openedAt: number;
}

function sanitize(part: string): string {
  return part.replace(/[^A-Za-z0-9-]/g, '_');
}

function segmentName(partition: SegmentPartition, firstSeq: number, bootId: string): string {
  return [
    sanitize(partition.account),
    partition.dt,
    partition.hr,
    `${firstSeq}-${sanitize(bootId)}`,
  ].join('~');
}

function parseName(name: string): Omit<SealedSegment, 'bytes' | 'mtimeMs'> | null {
  const match = /^([A-Za-z0-9_-]+)~(\d{4}-\d{2}-\d{2})~(\d{2})~(\d+)-([A-Za-z0-9_-]+)\.seg$/.exec(
    name
  );
  if (!match) {
    return null;
  }
  const [, account, dt, hr, firstSeq, bootId] = match;
  if (!(account && dt && hr && firstSeq && bootId)) {
    return null;
  }
  return { name, partition: { account, dt, hr }, firstSeq: Number(firstSeq), bootId };
}

export class Spool {
  private readonly options: SpoolOptions;
  private key: Buffer | null = null;
  private open: OpenSegment | null = null;
  private bytesOnDisk: number | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: SpoolOptions) {
    this.options = options;
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  /** Run `task` after every earlier call has settled. */
  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.chain.then(task, task);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async loadKey(create: boolean): Promise<Buffer> {
    if (this.key) {
      return this.key;
    }
    try {
      // A symlink here could make an unrelated file the key, and have its mode changed.
      if ((await lstat(this.options.keyPath)).isSymbolicLink()) {
        throw new SpoolKeyError('The spool key path is a symbolic link');
      }
      const existing = await readFile(this.options.keyPath);
      if (existing.length === KEY_BYTES) {
        await this.requireOwnerOnly();
        this.key = existing;
        return existing;
      }
      // A crash between creating the key and writing it leaves a short file. With
      // nothing encrypted under it, it is safe to start again; otherwise it is a loss.
      if (!(create && (await this.names()).length === 0)) {
        throw new SpoolKeyError('The spool key file is the wrong size');
      }
      await rm(this.options.keyPath, { force: true });
    } catch (error) {
      if (error instanceof SpoolKeyError) {
        throw error;
      }
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    if (!create) {
      throw new SpoolKeyError('The spool key is missing');
    }
    const key = randomBytes(KEY_BYTES);
    await mkdir(join(this.options.keyPath, '..'), { recursive: true, mode: 0o700 });
    // Written whole, then renamed, so a crash never leaves a short key behind.
    const staged = `${this.options.keyPath}.tmp`;
    await writeFile(staged, key, { mode: 0o600 });
    await rename(staged, this.options.keyPath);
    this.key = key;
    return key;
  }

  /** A key anyone else can read protects nothing: tighten a loose one, or refuse it. */
  private async requireOwnerOnly(): Promise<void> {
    const { mode } = await stat(this.options.keyPath);
    if ((mode & 0o077) === 0) {
      return;
    }
    try {
      await chmod(this.options.keyPath, 0o600);
    } catch {
      throw new SpoolKeyError(
        'The spool key file is readable by other users and could not be fixed'
      );
    }
  }

  private async diskBytes(): Promise<number> {
    if (this.bytesOnDisk === null) {
      let total = 0;
      for (const name of await this.names()) {
        total += (await stat(join(this.options.dir, name))).size;
      }
      this.bytesOnDisk = total;
    }
    return this.bytesOnDisk;
  }

  private async names(): Promise<string[]> {
    try {
      return await readdir(this.options.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }
  }

  /** Seal segments a previous run left open, so a crash loses nothing already written. */
  recover(): Promise<void> {
    return this.serial(async () => {
      for (const name of await this.names()) {
        if (name.endsWith('.seg.open')) {
          await rename(join(this.options.dir, name), join(this.options.dir, name.slice(0, -5)));
        }
      }
    });
  }

  /**
   * Append one batch of lines to the open segment of `partition`, sealing the
   * segment first if the partition changed. Returns false, writing nothing,
   * when the spool is at its cap: the newest records are the ones dropped.
   */
  append(
    partition: SegmentPartition,
    firstSeq: number,
    bootId: string,
    lines: readonly string[]
  ): Promise<boolean> {
    return this.serial(async () => {
      const key = await this.loadKey(true);
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(`${lines.join('\n')}\n`, 'utf8'), cipher.final()]);
      const frame = Buffer.concat([iv, body, cipher.getAuthTag()]);
      const framed = Buffer.alloc(4 + frame.length);
      framed.writeUInt32BE(frame.length, 0);
      frame.copy(framed, 4);

      if ((await this.diskBytes()) + framed.length > this.options.maxBytes) {
        return false;
      }
      if (
        this.open &&
        (this.open.partition.account !== partition.account ||
          this.open.partition.dt !== partition.dt ||
          this.open.partition.hr !== partition.hr)
      ) {
        await this.sealOpen();
      }
      if (!this.open) {
        await mkdir(this.options.dir, { recursive: true, mode: 0o700 });
        this.open = {
          name: `${segmentName(partition, firstSeq, bootId)}.seg.open`,
          partition,
          bytes: 0,
          openedAt: this.now(),
        };
      }
      try {
        await appendFile(join(this.options.dir, this.open.name), framed, { mode: 0o600 });
      } catch (error) {
        // A partial write leaves a torn frame mid-segment; later frames would be
        // unreadable behind it. Start a new segment and recount on the next append.
        await this.sealOpen().catch(() => undefined);
        this.bytesOnDisk = null;
        throw error;
      }
      this.open.bytes += framed.length;
      this.bytesOnDisk = (this.bytesOnDisk ?? 0) + framed.length;
      if (this.open.bytes >= this.options.segmentBytes) {
        await this.sealOpen();
      }
      return true;
    });
  }

  private async sealOpen(): Promise<void> {
    if (!this.open) {
      return;
    }
    const { name } = this.open;
    this.open = null;
    await rename(join(this.options.dir, name), join(this.options.dir, name.slice(0, -5)));
  }

  /** Seal the open segment if it is at least `minAgeMs` old, or always when 0. */
  seal(minAgeMs = 0): Promise<void> {
    return this.serial(async () => {
      if (this.open && this.now() - this.open.openedAt >= minAgeMs) {
        await this.sealOpen();
      }
    });
  }

  /** Sealed segments, oldest first. */
  listSealed(): Promise<SealedSegment[]> {
    return this.serial(async () => {
      const segments: SealedSegment[] = [];
      for (const name of await this.names()) {
        const parsed = parseName(name);
        if (!parsed) {
          continue;
        }
        const info = await stat(join(this.options.dir, name));
        segments.push({ ...parsed, bytes: info.size, mtimeMs: info.mtimeMs });
      }
      return segments.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
    });
  }

  /**
   * Decrypt a sealed segment into its lines. A torn final frame is skipped; a
   * frame that does not authenticate means the wrong key and throws.
   */
  read(name: string): Promise<{ lines: string[]; torn: boolean }> {
    return this.serial(async () => {
      const key = await this.loadKey(false);
      const data = await readFile(join(this.options.dir, name));
      const lines: string[] = [];
      let offset = 0;
      let torn = false;
      while (offset < data.length) {
        if (offset + 4 > data.length) {
          torn = true;
          break;
        }
        const length = data.readUInt32BE(offset);
        const end = offset + 4 + length;
        if (length < IV_BYTES + TAG_BYTES || end > data.length) {
          torn = true;
          break;
        }
        const iv = data.subarray(offset + 4, offset + 4 + IV_BYTES);
        const tag = data.subarray(end - TAG_BYTES, end);
        const ciphertext = data.subarray(offset + 4 + IV_BYTES, end - TAG_BYTES);
        try {
          const decipher = createDecipheriv('aes-256-gcm', key, iv);
          decipher.setAuthTag(tag);
          const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString(
            'utf8'
          );
          lines.push(...plain.split('\n').filter((line) => line.length > 0));
        } catch {
          throw new SpoolKeyError('A spool segment cannot be decrypted with the current key');
        }
        offset = end;
      }
      return { lines, torn };
    });
  }

  remove(name: string): Promise<void> {
    return this.serial(async () => {
      const path = join(this.options.dir, name);
      // Count what is on disk before removing, or a restart's first removal would
      // start the counter from zero while the backlog is still there.
      const total = await this.diskBytes();
      const size = await stat(path).then(
        (info) => info.size,
        () => 0
      );
      await rm(path, { force: true });
      this.bytesOnDisk = Math.max(0, total - size);
    });
  }

  /** Total bytes and the age of the oldest segment, for the status. */
  stats(): Promise<{ bytes: number; oldestMtimeMs: number | null }> {
    return this.serial(async () => {
      let oldest: number | null = null;
      for (const name of await this.names()) {
        const info = await stat(join(this.options.dir, name));
        oldest = oldest === null ? info.mtimeMs : Math.min(oldest, info.mtimeMs);
      }
      return { bytes: await this.diskBytes(), oldestMtimeMs: oldest };
    });
  }

  /** Delete every segment and the key. Used when the feature is turned off. */
  purge(): Promise<void> {
    return this.serial(async () => {
      this.open = null;
      this.key = null;
      this.bytesOnDisk = 0;
      await rm(this.options.dir, { recursive: true, force: true });
      await rm(this.options.keyPath, { force: true });
      await rm(`${this.options.keyPath}.tmp`, { force: true });
    });
  }
}
