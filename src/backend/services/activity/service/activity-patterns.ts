/**
 * Funnel step 1 of the Chief of Staff design (4.6): clusters of similar prompts, recurring
 * command sequences and repeated interventions, each with a cost. Pure and deterministic: the
 * same rows give the same output, in any input order.
 */
import { createHash } from 'node:crypto';
import { ACTIVE_GAP_MS, ACTIVE_TAIL_MS, truncateChars } from '@/shared/activity-time';

/** Jaccard similarity of word-pair sets at or above which two prompts are the same task. */
export const PROMPT_SIMILARITY_THRESHOLD = 0.6;
/** Only this many leading characters of a prompt are compared, so pasted logs do not dominate. */
export const PROMPT_COMPARE_CHARS = 1000;
export const SEQUENCE_MIN_LENGTH = 2;
export const SEQUENCE_MAX_LENGTH = 4;
/** One turn counts at most this long towards a command sequence's minutes. */
export const TURN_MINUTES_CAP = 30;
export const EXAMPLES_PER_PATTERN = 5;
export const LABEL_CHARS = 120;

export interface PatternPrompt {
  id: string;
  workspaceId: string;
  createdAt: number;
  text: string;
}

export interface PatternTurn {
  id: string;
  workspaceId: string;
  startedAt: number;
  endedAt: number | null;
  outcome: string | null;
  promptIds: string[];
  commandSigs: string[];
  interventions: { kind: string; sig: string }[];
}

export interface PatternExample {
  promptId: string | null;
  workspaceId: string;
  at: number;
}

export interface Pattern {
  kind: 'PROMPT_CLUSTER' | 'COMMAND_SEQUENCE' | 'INTERVENTION';
  key: string;
  label: string;
  cost: {
    occurrences: number;
    workspaces: number;
    turns: number;
    estimatedMinutes: number;
    interventions: number;
    failedOrInterruptedTurns: number;
    score: number;
  };
  examples: PatternExample[];
}

/** score = minutes + 5 per intervention + 5 per failed or interrupted turn + occurrences. */
export function scoreOf(cost: Omit<Pattern['cost'], 'score'>): number {
  return (
    cost.estimatedMinutes +
    5 * cost.interventions +
    5 * cost.failedOrInterruptedTurns +
    cost.occurrences
  );
}

/** New distinct runs counted per length; past this, only runs already seen keep counting. */
export const MAX_SEQUENCE_CANDIDATES = 200_000;

export const PATTERN_METHOD =
  `Prompts are lowercased, digits become 0, and the first ${PROMPT_COMPARE_CHARS} characters are split into words; ` +
  `two prompts are the same task when the Jaccard similarity of their word-pair sets is at least ${PROMPT_SIMILARITY_THRESHOLD} ` +
  '(single words compare as one-word sets). Prompts are visited oldest first and join the most similar earlier cluster, ' +
  'so results are deterministic. Command sequences are runs of 2 to 4 consecutive command signatures that appear in ' +
  'at least the minimum number of turns; a run contained in a longer run with the same count is dropped. ' +
  `The search for runs stops storing new candidate runs past ${MAX_SEQUENCE_CANDIDATES} per length. Interventions are approvals and questions with the same kind and signature. ` +
  `Prompt minutes are an ESTIMATE: for each prompt, the time to the user's next prompt in the same workspace, at most ${ACTIVE_GAP_MS / 60_000}, ` +
  `or ${ACTIVE_TAIL_MS / 60_000} when none follows. Command sequence minutes are an ESTIMATE: the duration of each turn containing the run, ` +
  `at most ${TURN_MINUTES_CAP} per turn. Cost score = minutes + 5 x interventions + 5 x failed or interrupted turns + occurrences; ` +
  'patterns are ranked by score, then occurrences, then key.';

export function normalizeWords(text: string): string[] {
  return text
    .slice(0, PROMPT_COMPARE_CHARS)
    .toLowerCase()
    .replace(/\d+/g, '0')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

/** Word pairs, or the single word when there is only one. Sorted unique strings. */
export function shingles(words: string[]): string[] {
  if (words.length === 0) {
    return [];
  }
  if (words.length === 1) {
    return [words[0] as string];
  }
  const set = new Set<string>();
  for (let index = 0; index < words.length - 1; index += 1) {
    set.add(`${words[index]} ${words[index + 1]}`);
  }
  return [...set].sort();
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const item of small) {
    if (large.has(item)) {
      shared += 1;
    }
  }
  return shared / (a.size + b.size - shared);
}

function hashKey(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function byTimeThenId<T extends { createdAt: number; id: string }>(a: T, b: T): number {
  return a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

interface Cluster {
  members: PatternPrompt[];
  size: number;
}

/**
 * Leader clustering: each prompt joins the most similar earlier cluster at or above the threshold.
 * An inverted index from word pair to the clusters whose first prompt has it means a prompt is only
 * scored against clusters that share a pair with it, and the shared count is its intersection.
 */
export function clusterPrompts(prompts: PatternPrompt[]): PatternPrompt[][] {
  const clusters: Cluster[] = [];
  const index = new Map<string, number[]>();
  for (const prompt of [...prompts].sort(byTimeThenId)) {
    const set = shingles(normalizeWords(prompt.text));
    if (set.length === 0) {
      continue;
    }
    const shared = new Map<number, number>();
    for (const shingle of set) {
      for (const clusterIndex of index.get(shingle) ?? []) {
        shared.set(clusterIndex, (shared.get(clusterIndex) ?? 0) + 1);
      }
    }
    let best = -1;
    let bestScore = 0;
    for (const [clusterIndex, common] of shared) {
      const score = common / (set.length + (clusters[clusterIndex] as Cluster).size - common);
      // Ties go to the earlier cluster, whatever order the map was filled in.
      if (
        score >= PROMPT_SIMILARITY_THRESHOLD &&
        (score > bestScore || (score === bestScore && clusterIndex < best))
      ) {
        best = clusterIndex;
        bestScore = score;
      }
    }
    if (best >= 0) {
      (clusters[best] as Cluster).members.push(prompt);
      continue;
    }
    clusters.push({ members: [prompt], size: set.length });
    for (const shingle of set) {
      const list = index.get(shingle) ?? [];
      list.push(clusters.length - 1);
      index.set(shingle, list);
    }
  }
  return clusters.map((cluster) => cluster.members);
}

function excerpt(text: string): string {
  const { text: cut, cut: wasCut } = truncateChars(text.replace(/\s+/g, ' ').trim(), LABEL_CHARS);
  return wasCut ? `${cut}…` : cut;
}

const FAILED_OR_INTERRUPTED = new Set(['FAILED', 'TIMED_OUT', 'INTERRUPTED']);

function turnCost(turns: PatternTurn[]) {
  return {
    interventions: turns.reduce((sum, turn) => sum + turn.interventions.length, 0),
    failedOrInterruptedTurns: turns.filter(
      (turn) => turn.outcome !== null && FAILED_OR_INTERRUPTED.has(turn.outcome)
    ).length,
  };
}

function promptMinutes(prompts: PatternPrompt[]): Map<string, number> {
  const byWorkspace = new Map<string, PatternPrompt[]>();
  for (const prompt of prompts) {
    const list = byWorkspace.get(prompt.workspaceId) ?? [];
    list.push(prompt);
    byWorkspace.set(prompt.workspaceId, list);
  }
  const minutes = new Map<string, number>();
  for (const list of byWorkspace.values()) {
    list.sort(byTimeThenId);
    list.forEach((prompt, index) => {
      const next = list[index + 1];
      const ms = next ? Math.min(next.createdAt - prompt.createdAt, ACTIVE_GAP_MS) : ACTIVE_TAIL_MS;
      minutes.set(prompt.id, ms / 60_000);
    });
  }
  return minutes;
}

function promptClusterPatterns(
  prompts: PatternPrompt[],
  turns: PatternTurn[],
  minOccurrences: number
): Pattern[] {
  const minutes = promptMinutes(prompts);
  const turnsByPrompt = new Map<string, PatternTurn[]>();
  for (const turn of turns) {
    for (const id of turn.promptIds) {
      turnsByPrompt.set(id, [...(turnsByPrompt.get(id) ?? []), turn]);
    }
  }
  const patterns: Pattern[] = [];
  for (const members of clusterPrompts(prompts)) {
    if (members.length < minOccurrences) {
      continue;
    }
    const clusterTurns = [
      ...new Set(members.flatMap((member) => turnsByPrompt.get(member.id) ?? [])),
    ];
    const cost = {
      occurrences: members.length,
      workspaces: new Set(members.map((member) => member.workspaceId)).size,
      turns: clusterTurns.length,
      estimatedMinutes: Math.round(
        members.reduce((sum, member) => sum + (minutes.get(member.id) ?? 0), 0)
      ),
      ...turnCost(clusterTurns),
    };
    const first = members[0] as PatternPrompt;
    patterns.push({
      kind: 'PROMPT_CLUSTER',
      key: `prompt-${hashKey(first.id)}`,
      label: excerpt(first.text),
      cost: { ...cost, score: scoreOf(cost) },
      examples: members.slice(0, EXAMPLES_PER_PATTERN).map((member) => ({
        promptId: member.id,
        workspaceId: member.workspaceId,
        at: member.createdAt,
      })),
    });
  }
  return patterns;
}

function turnMinutes(turn: PatternTurn): number {
  if (turn.endedAt === null) {
    return 0;
  }
  return Math.min(Math.max(turn.endedAt - turn.startedAt, 0) / 60_000, TURN_MINUTES_CAP);
}

const RUN_SEPARATOR = '\u0000';

interface Run {
  sigs: string[];
  turns: Set<PatternTurn>;
}

/**
 * Runs of 2 to 4 signatures in at least `minOccurrences` turns. Counted level by level: a run can
 * only repeat if its first signatures already do, so rare runs are never stored.
 */
function frequentRuns(turns: PatternTurn[], minOccurrences: number): Run[] {
  const all: Run[] = [];
  let previous: Set<string> | null = null;
  for (let length = SEQUENCE_MIN_LENGTH; length <= SEQUENCE_MAX_LENGTH; length += 1) {
    const counts = new Map<string, Run>();
    for (const turn of turns) {
      const sigs = turn.commandSigs;
      for (let start = 0; start + length <= sigs.length; start += 1) {
        const run = sigs.slice(start, start + length);
        if (previous && !previous.has(run.slice(0, -1).join(RUN_SEPARATOR))) {
          continue;
        }
        const key = run.join(RUN_SEPARATOR);
        let entry = counts.get(key);
        if (!entry) {
          if (counts.size >= MAX_SEQUENCE_CANDIDATES) {
            continue;
          }
          entry = { sigs: run, turns: new Set() };
          counts.set(key, entry);
        }
        entry.turns.add(turn);
      }
    }
    const kept = [...counts].filter(([, entry]) => entry.turns.size >= minOccurrences);
    previous = new Set(kept.map(([key]) => key));
    for (const [, entry] of kept) {
      all.push(entry);
    }
  }
  return all;
}

function commandSequencePatterns(turns: PatternTurn[], minOccurrences: number): Pattern[] {
  const runs = frequentRuns(turns, minOccurrences).filter(
    // A run of one repeated command is a loop, not a sequence.
    (run) => new Set(run.sigs).size > 1
  );
  const frequent = runs.map((run) => [run.sigs.join(' → '), run.turns, run.sigs] as const);
  // A run is covered when a longer run containing it has the same support. Each run marks its own
  // shorter sub-runs, so no run is compared against all the others.
  const support = new Map(runs.map((run) => [run.sigs.join(RUN_SEPARATOR), run.turns.size]));
  const covered = new Set<string>();
  for (const run of runs) {
    for (let length = SEQUENCE_MIN_LENGTH; length < run.sigs.length; length += 1) {
      for (let start = 0; start + length <= run.sigs.length; start += 1) {
        const key = run.sigs.slice(start, start + length).join(RUN_SEPARATOR);
        if (support.get(key) === run.turns.size) {
          covered.add(key);
        }
      }
    }
  }
  const contained = (sigs: readonly string[]) => covered.has(sigs.join(RUN_SEPARATOR));
  const patterns: Pattern[] = [];
  for (const [key, set, sigs] of frequent) {
    if (contained(sigs)) {
      continue;
    }
    const matched = [...set].sort((a, b) => a.startedAt - b.startedAt);
    const cost = {
      occurrences: matched.length,
      workspaces: new Set(matched.map((turn) => turn.workspaceId)).size,
      turns: matched.length,
      estimatedMinutes: Math.round(matched.reduce((sum, turn) => sum + turnMinutes(turn), 0)),
      ...turnCost(matched),
    };
    patterns.push({
      kind: 'COMMAND_SEQUENCE',
      key: `sequence-${hashKey(key)}`,
      label: key,
      cost: { ...cost, score: scoreOf(cost) },
      examples: matched.slice(0, EXAMPLES_PER_PATTERN).map((turn) => ({
        promptId: turn.promptIds[0] ?? null,
        workspaceId: turn.workspaceId,
        at: turn.startedAt,
      })),
    });
  }
  return patterns;
}

function interventionPatterns(turns: PatternTurn[], minOccurrences: number): Pattern[] {
  const groups = new Map<string, { turns: Set<PatternTurn>; count: number }>();
  for (const turn of turns) {
    for (const intervention of turn.interventions) {
      const key = `${intervention.kind} ${intervention.sig}`;
      const group = groups.get(key) ?? { turns: new Set(), count: 0 };
      group.turns.add(turn);
      group.count += 1;
      groups.set(key, group);
    }
  }
  const patterns: Pattern[] = [];
  for (const [key, group] of groups) {
    if (group.count < minOccurrences) {
      continue;
    }
    const matched = [...group.turns].sort((a, b) => a.startedAt - b.startedAt);
    const cost = {
      occurrences: group.count,
      workspaces: new Set(matched.map((turn) => turn.workspaceId)).size,
      turns: matched.length,
      estimatedMinutes: 0,
      interventions: group.count,
      failedOrInterruptedTurns: turnCost(matched).failedOrInterruptedTurns,
    };
    patterns.push({
      kind: 'INTERVENTION',
      key: `intervention-${hashKey(key)}`,
      label: key,
      cost: { ...cost, score: scoreOf(cost) },
      examples: matched.slice(0, EXAMPLES_PER_PATTERN).map((turn) => ({
        promptId: turn.promptIds[0] ?? null,
        workspaceId: turn.workspaceId,
        at: turn.startedAt,
      })),
    });
  }
  return patterns;
}

export function findPatterns(input: {
  prompts: PatternPrompt[];
  turns: PatternTurn[];
  minOccurrences: number;
  limit: number;
}): Pattern[] {
  const turns = [...input.turns].sort(
    (a, b) => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
  return [
    ...promptClusterPatterns(input.prompts, turns, input.minOccurrences),
    ...commandSequencePatterns(turns, input.minOccurrences),
    ...interventionPatterns(turns, input.minOccurrences),
  ]
    .sort(
      (a, b) =>
        b.cost.score - a.cost.score ||
        b.cost.occurrences - a.cost.occurrences ||
        (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    )
    .slice(0, input.limit);
}
