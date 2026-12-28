/** Server-side style pattern finding: near-duplicate prompts and recurring command sequences. */

export interface PromptSample {
  text: string;
  workspaceId: string;
  at: number;
}

export interface PromptCluster {
  count: number;
  workspaces: number;
  example: string;
  firstAt: number;
  lastAt: number;
}

const SHINGLE_SIZE = 3;

export function normalizePromptTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/gu, ' url ')
    .replace(/[`'"]/gu, '')
    .replace(/\d+/gu, '0')
    .split(/[^\p{L}\p{N}_]+/u)
    .filter(Boolean);
}

export function shingles(tokens: string[], size = SHINGLE_SIZE): Set<string> {
  const result = new Set<string>();
  const k = Math.min(size, tokens.length);
  if (k <= 0) {
    return result;
  }
  for (let index = 0; index + k <= tokens.length; index += 1) {
    result.add(tokens.slice(index, index + k).join(' '));
  }
  return result;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) {
    return 1;
  }
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) {
      intersection += 1;
    }
  }
  return intersection / (a.size + b.size - intersection);
}

export function clusterPrompts(
  samples: PromptSample[],
  options: { threshold: number; minCount: number; limit: number }
): PromptCluster[] {
  const clusters: { shingles: Set<string>; members: PromptSample[] }[] = [];
  for (const sample of samples) {
    const set = shingles(normalizePromptTokens(sample.text));
    if (set.size === 0) {
      continue;
    }
    let best: (typeof clusters)[number] | undefined;
    let bestScore = -1;
    for (const cluster of clusters) {
      const score = jaccard(set, cluster.shingles);
      if (score >= options.threshold && score > bestScore) {
        best = cluster;
        bestScore = score;
      }
    }
    if (best) {
      best.members.push(sample);
    } else {
      clusters.push({ shingles: set, members: [sample] });
    }
  }
  return clusters
    .filter((cluster) => cluster.members.length >= options.minCount)
    .map(({ members }) => ({
      count: members.length,
      workspaces: new Set(members.map((member) => member.workspaceId)).size,
      example: members[0]?.text ?? '',
      firstAt: Math.min(...members.map((member) => member.at)),
      lastAt: Math.max(...members.map((member) => member.at)),
    }))
    .sort((a, b) => b.count - a.count || b.workspaces - a.workspaces)
    .slice(0, options.limit);
}

export interface SequenceStat {
  sequence: string[];
  count: number;
  workspaces: number;
}

/** Counts consecutive command runs of length 2 and 3, once per turn. */
export function recurringSequences(
  turns: { workspaceId: string; signatures: string[] }[],
  options: { minCount: number; limit: number }
): SequenceStat[] {
  const stats = new Map<string, { sequence: string[]; count: number; workspaces: Set<string> }>();
  for (const turn of turns) {
    const seenInTurn = new Set<string>();
    for (const size of [2, 3]) {
      for (let index = 0; index + size <= turn.signatures.length; index += 1) {
        const sequence = turn.signatures.slice(index, index + size);
        const key = sequence.join(' > ');
        if (seenInTurn.has(key)) {
          continue;
        }
        seenInTurn.add(key);
        const stat = stats.get(key) ?? { sequence, count: 0, workspaces: new Set<string>() };
        stat.count += 1;
        stat.workspaces.add(turn.workspaceId);
        stats.set(key, stat);
      }
    }
  }
  return [...stats.values()]
    .filter((stat) => stat.count >= options.minCount)
    .map((stat) => ({
      sequence: stat.sequence,
      count: stat.count,
      workspaces: stat.workspaces.size,
    }))
    .sort((a, b) => b.count - a.count || b.sequence.length - a.sequence.length)
    .slice(0, options.limit);
}
