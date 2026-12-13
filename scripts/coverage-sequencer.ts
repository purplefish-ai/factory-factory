import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import {
  balanceTests,
  type DurationHistory,
  estimateDurations,
  historyDigest,
  type ProjectSchedule,
  parseHistory,
} from '../.github/coverage-merge/timings';

export function testId(root: string, project: string, moduleId: string): string {
  return `${project}:${path.relative(root, moduleId).replaceAll('\\', '/')}`;
}

export type LoadedHistory = { history: DurationHistory; digest: string };

export async function readDurationHistory(
  filePath: string,
  warn: (message: string) => void
): Promise<LoadedHistory> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return { history: parseHistory(raw), digest: historyDigest(raw) };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { history: {}, digest: historyDigest(undefined) };
    }
    // History is an optional optimization. An unexpected read failure stays
    // observable without aborting a complete deterministic test assignment;
    // the merge rejects it if another shard read a snapshot.
    warn(
      `[coverage] Cannot read duration history; using deterministic estimates: ${error instanceof Error ? error.message : String(error)}`
    );
    return { history: {}, digest: 'unreadable' };
  }
}

// Per-file worker cost outside a file's measured diagnostics: starting a fresh
// worker (or VM context) and collecting its coverage. Fitted to CI shard wall
// times: 4 vCPU runners, measured durations plus this overhead on 3 workers
// predict each shard's run within about 2%.
const ISOLATED_FILE_OVERHEAD_MS = 200;
const VM_FILE_OVERHEAD_MS = 100;

function schedule(file: TestSpecification): ProjectSchedule {
  const { config } = file.project;
  const vm = file.pool === 'vmForks' || file.pool === 'vmThreads';
  return {
    group: config.sequence.groupOrder,
    workers: config.maxWorkers,
    overheadMs: vm ? VM_FILE_OVERHEAD_MS : config.isolate ? ISOLATED_FILE_OVERHEAD_MS : 0,
  };
}

export default class CoverageSequencer extends BaseSequencer {
  private loaded: Promise<LoadedHistory> | undefined;

  private history(): Promise<LoadedHistory> {
    this.loaded ??= readDurationHistory(
      path.join(this.ctx.config.root, '.vitest/timings-history.json'),
      (message) => this.ctx.logger.warn(message)
    );
    return this.loaded;
  }

  private id(file: TestSpecification): string {
    return testId(this.ctx.config.root, file.project.name, file.moduleId);
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) {
      throw new Error('Coverage CI requires --shard');
    }
    const { history, digest } = await this.history();
    const all = files.map((file) => this.id(file));
    const projects = Object.fromEntries(files.map((file) => [file.project.name, schedule(file)]));
    const assigned = balanceTests(all, history, shard.count, projects)[shard.index - 1] ?? [];
    const known = all.filter((key) => history[key] !== undefined).length;
    this.ctx.logger.log(
      `[coverage] Shard ${shard.index}/${shard.count}: ${known}/${all.length} files have measured durations`
    );
    const selected = new Set(assigned);
    await mkdir(path.join(root, '.vitest/results'), { recursive: true });
    await writeFile(
      path.join(root, `.vitest/results/plan-${shard.index}.json`),
      JSON.stringify({ count: shard.count, history: digest, all, assigned })
    );
    return files.filter((file) => selected.has(this.id(file)));
  }

  // Vitest's order (group, project, isolated first) with measured history in
  // place of its results cache, which CI lacks: the slowest files start first
  // instead of the largest, so none is left running alone at the end.
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { history } = await this.history();
    const ids = new Map(files.map((file) => [file, this.id(file)]));
    const estimates = estimateDurations([...new Set(ids.values())], history);
    const estimate = (file: TestSpecification) => estimates.get(ids.get(file) ?? '') ?? 0;
    const id = (file: TestSpecification) => ids.get(file) ?? '';
    return [...files].sort((a, b) => {
      const group = a.project.config.sequence.groupOrder - b.project.config.sequence.groupOrder;
      if (group !== 0) {
        return group;
      }
      if (a.project.name !== b.project.name) {
        return a.project.name < b.project.name ? -1 : 1;
      }
      if (a.project.config.isolate !== b.project.config.isolate) {
        return a.project.config.isolate ? -1 : 1;
      }
      return estimate(b) - estimate(a) || (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0);
    });
  }
}
