import { createHash } from 'node:crypto';
import { z } from 'zod';

export const TIMING_FORMAT_VERSION = 2;
export const MAX_RECORDED_DURATION_MS = 3_600_000;
// Recent samples per file. A runner's speed and its neighbours in the same
// worker pool move one measurement by ±20%; the median of the last few runs
// keeps that noise out of the next assignment.
export const MAX_DURATION_SAMPLES = 5;
const DEFAULT_ESTIMATE_MS = 1000;
const duration = z.number().finite().positive().max(MAX_RECORDED_DURATION_MS);
const legacyHistorySchema = z.object({
  version: z.literal(1),
  durations: z.record(z.string(), duration),
});
const historySchema = z.object({
  version: z.literal(TIMING_FORMAT_VERSION),
  samples: z.record(z.string(), z.array(duration).min(1).max(MAX_DURATION_SAMPLES)),
});
const reportSchema = z.object({
  version: z.literal(TIMING_FORMAT_VERSION),
  shard: z.number().int().positive(),
  count: z.number().int().positive(),
  history: z.string(),
  all: z.array(z.string()),
  assigned: z.array(z.string()),
  passed: z.literal(true),
  tests: z.array(z.object({ id: z.string(), duration })),
});

/** Recent measured durations per test id, oldest first. */
export type DurationHistory = Record<string, number[]>;

/** How a project's files run inside one shard. */
export type ProjectSchedule = {
  /** `sequence.groupOrder`: groups run one after another. */
  group: number;
  /** Concurrent files in the project's group. */
  workers: number;
  /** Per-file cost outside the measured diagnostics: worker start, coverage. */
  overheadMs: number;
};

export function createHistorySnapshot(samples: DurationHistory) {
  return historySchema.parse({ version: TIMING_FORMAT_VERSION, samples });
}

/** Parses current or previous-format history. Anything else is no history. */
export function parseHistory(raw: string): DurationHistory {
  try {
    const json: unknown = JSON.parse(raw);
    const legacy = legacyHistorySchema.safeParse(json);
    if (legacy.success) {
      return Object.fromEntries(
        Object.entries(legacy.data.durations).map(([id, value]) => [id, [value]])
      );
    }
    return historySchema.parse(json).samples;
  } catch {
    return {};
  }
}

/** Identifies the exact snapshot every shard and the merge must share. */
export function historyDigest(raw: string | undefined): string {
  return raw === undefined ? 'none' : createHash('sha256').update(raw).digest('hex');
}

/** Appends this run's measurements; files no longer discovered are dropped. */
export function appendSamples(
  previous: DurationHistory,
  measured: Record<string, number>
): DurationHistory {
  return Object.fromEntries(
    Object.entries(measured).map(([id, value]) => [
      id,
      [...(previous[id] ?? []), value].slice(-MAX_DURATION_SAMPLES),
    ])
  );
}

function median(values: number[]): number | undefined {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) {
    return undefined;
  }
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? upper) + upper) / 2 : upper;
}

function projectOf(id: string): string {
  return id.split(':')[0] ?? '';
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Estimated duration of each id: the median of its samples, or for a new file
 * the median of its project's known files. Without history every file gets the
 * same estimate, which gives a deterministic assignment by test id.
 */
export function estimateDurations(ids: string[], history: DurationHistory): Map<string, number> {
  const known = new Map<string, number>();
  const byProject = new Map<string, number[]>();
  for (const id of ids) {
    const value = median(history[id] ?? []);
    if (value !== undefined) {
      known.set(id, value);
      const project = byProject.get(projectOf(id)) ?? [];
      project.push(value);
      byProject.set(projectOf(id), project);
    }
  }
  return new Map(
    ids.map((id) => [
      id,
      known.get(id) ?? median(byProject.get(projectOf(id)) ?? []) ?? DEFAULT_ESTIMATE_MS,
    ])
  );
}

const defaultSchedule: ProjectSchedule = { group: 0, workers: 1, overheadMs: 0 };

function compareProjects(a: string, b: string, projects: Record<string, ProjectSchedule>): number {
  return (
    (projects[a] ?? defaultSchedule).group - (projects[b] ?? defaultSchedule).group ||
    compareIds(a, b)
  );
}

/**
 * Wall time of files in run order on a worker pool: each starts on the first
 * free worker, and each group waits for the previous one.
 */
function makespan(
  ordered: string[],
  estimates: Map<string, number>,
  projects: Record<string, ProjectSchedule>
): number {
  let start = 0;
  let end = 0;
  let group: number | undefined;
  let free: number[] = [];
  for (const id of ordered) {
    const schedule = projects[projectOf(id)] ?? defaultSchedule;
    if (schedule.group !== group) {
      group = schedule.group;
      start = end;
      free = Array.from({ length: Math.max(1, schedule.workers) }, () => start);
    }
    // Few workers: a linear scan beats a heap.
    let index = 0;
    for (let candidate = 1; candidate < free.length; candidate++) {
      if ((free[candidate] ?? 0) < (free[index] ?? 0)) {
        index = candidate;
      }
    }
    const finish = (free[index] ?? start) + (estimates.get(id) ?? 0) + schedule.overheadMs;
    free[index] = finish;
    end = Math.max(end, finish);
  }
  return end;
}

/**
 * Splits test ids into `count` shards with similar estimated wall time. Files
 * are placed longest first, each on the shard whose simulated run would finish
 * earliest with it. The simulation runs files in the sequencer's order (group,
 * project, longest first) on each project's workers, so the shard with a long
 * file that starts late, after another project, takes less other work.
 */
export function balanceTests(
  ids: string[],
  history: DurationHistory,
  count: number,
  projects: Record<string, ProjectSchedule> = {}
): string[][] {
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`Invalid shard count: ${count}`);
  }
  unique(ids);
  const estimates = estimateDurations(ids, history);
  const longestFirst = [...ids].sort(
    (a, b) => (estimates.get(b) ?? 0) - (estimates.get(a) ?? 0) || compareIds(a, b)
  );
  // Files arrive longest first, so appending to its project keeps each
  // project's list in run order; only the project order needs sorting.
  const projectOrder = [...new Set(ids.map(projectOf))].sort((a, b) =>
    compareProjects(a, b, projects)
  );
  const shards = Array.from({ length: count }, () => ({
    projects: new Map<string, string[]>(projectOrder.map((project) => [project, []])),
    total: 0,
  }));
  const ordered = (shard: (typeof shards)[number], extra?: string) =>
    projectOrder.flatMap((project) => {
      const files = shard.projects.get(project) ?? [];
      return extra !== undefined && projectOf(extra) === project ? [...files, extra] : files;
    });
  for (const id of longestFirst) {
    let best: { shard: (typeof shards)[number]; finish: number } | undefined;
    for (const shard of shards) {
      const finish = makespan(ordered(shard, id), estimates, projects);
      if (
        !best ||
        finish < best.finish ||
        (finish === best.finish && shard.total < best.shard.total)
      ) {
        best = { shard, finish };
      }
    }
    if (best) {
      best.shard.projects.get(projectOf(id))?.push(id);
      best.shard.total += estimates.get(id) ?? 0;
    }
  }
  return shards.map((shard) => ordered(shard));
}

function unique(ids: string[]): Set<string> {
  const result = new Set(ids);
  if (result.size !== ids.length) {
    throw new Error('Duplicate test assignment or result');
  }
  return result;
}

function sameTests(expected: string[], actual: string[]): void {
  const a = unique(expected);
  const b = unique(actual);
  if (a.size !== b.size || [...a].some((id) => !b.has(id))) {
    throw new Error('Incomplete or inconsistent test assignment/results');
  }
}

/**
 * Requires one successful report from each of `count` shards, planned from the
 * same discovery and the same history snapshot, that together ran every file
 * exactly once. Returns the measured durations, also by shard in index order,
 * and the shared snapshot digest.
 */
export function validateReports(
  input: unknown,
  count: number
): { durations: Record<string, number>; shards: Record<string, number>[]; history: string } {
  const reports = z.array(reportSchema).length(count).parse(input);
  const [first] = reports;
  if (!first) {
    throw new Error('Require every shard report');
  }
  const shards = new Set(reports.map((report) => report.shard));
  if (
    reports.some((report) => report.count !== count || report.shard > count) ||
    shards.size !== count
  ) {
    throw new Error('Require every shard report');
  }
  if (reports.some((report) => report.history !== first.history)) {
    throw new Error('Shards planned from different duration history snapshots');
  }
  for (const report of reports) {
    sameTests(first.all, report.all);
  }
  sameTests(
    first.all,
    reports.flatMap((report) => report.assigned)
  );
  for (const report of reports) {
    sameTests(
      report.assigned,
      report.tests.map((test) => test.id)
    );
  }
  if (!first.all.length) {
    throw new Error('No tests discovered');
  }
  const shardDurations = [...reports]
    .sort((a, b) => a.shard - b.shard)
    .map((report) => Object.fromEntries(report.tests.map((test) => [test.id, test.duration])));
  return {
    durations: Object.assign({}, ...shardDurations),
    shards: shardDurations,
    history: first.history,
  };
}

// Files below this estimate mostly measure worker start-up, not runner speed.
const MIN_SPEED_SAMPLE_MS = 100;
const MIN_SPEED_SAMPLES = 20;

/**
 * Removes each shard runner's speed from its measurements. Shards of one run
 * land on runners up to ~1.5x apart, which moves every file on a runner
 * alike. A shard's speed is the median of measured/estimated over its files
 * with history, relative to the run's geometric mean, so the run as a whole
 * keeps its own scale. Shards with too few estimated files keep speed 1.
 */
export function normalizeShardSpeeds(
  shards: Record<string, number>[],
  previous: DurationHistory
): { durations: Record<string, number>; speeds: number[] } {
  const raw = shards.map((measured) => {
    const ratios = Object.entries(measured).flatMap(([id, value]) => {
      const estimate = median(previous[id] ?? []);
      return estimate !== undefined && estimate >= MIN_SPEED_SAMPLE_MS
        ? [Math.log(value / estimate)]
        : [];
    });
    return ratios.length >= MIN_SPEED_SAMPLES ? Math.exp(median(ratios) ?? 0) : undefined;
  });
  const known = raw.filter((speed): speed is number => speed !== undefined);
  const scale = known.length
    ? Math.exp(known.reduce((sum, speed) => sum + Math.log(speed), 0) / known.length)
    : 1;
  const speeds = raw.map((speed) => (speed === undefined ? 1 : speed / scale));
  return {
    durations: Object.assign(
      {},
      ...shards.map((measured, index) =>
        Object.fromEntries(
          Object.entries(measured).map(([id, value]) => [
            id,
            Math.min(MAX_RECORDED_DURATION_MS, value / (speeds[index] ?? 1)),
          ])
        )
      )
    ),
    speeds,
  };
}
