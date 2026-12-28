/** Builds the activity report from sessions and their parsed history. */
import type { SessionActivity, TimeWindow } from './history';
import type { PromptOrigin } from './origin';
import {
  clusterPrompts,
  type PromptCluster,
  recurringSequences,
  type SequenceStat,
  type PromptSample,
} from './patterns';
import { buildBlocks, type Block, localDay, startOfNextLocalDay, totalMinutes } from './time';

export interface ReportOptions {
  window: TimeWindow;
  timeZone: string;
  gapMinutes: number;
  tailMinutes: number;
  promptChars: number;
  top: number;
  clusterThreshold: number;
  minRepeat: number;
}

export interface LoadedSession {
  sessionId: string;
  workspaceId: string;
  workspaceName: string;
  projectId: string;
  projectName: string;
  provider: 'CLAUDE' | 'CODEX';
  activity: SessionActivity;
}

export interface SkippedSession {
  workspaceName: string;
  provider: string;
  reason: 'NO_PROVIDER_SESSION_ID' | 'HISTORY_NOT_FOUND' | 'READ_ERROR';
}

export interface PrOutcome {
  number: number | null;
  state: string;
  detached: boolean;
}

export interface WorkspaceReport {
  workspaceId: string;
  name: string;
  sessions: number;
  humanPrompts: { at: string; text: string }[];
  otherPromptCounts: Record<string, number>;
  estimatedActiveMinutes: number;
  blocks: number;
  turns: number;
  assistantMessages: number;
  toolCounts: Record<string, number>;
  topCommands: { signature: string; count: number }[];
  topSequences: SequenceStat[];
  pullRequests: PrOutcome[];
}

export interface ProjectReport {
  projectId: string;
  name: string;
  estimatedActiveMinutes: number;
  humanPrompts: number;
  workspaces: WorkspaceReport[];
}

export interface Report {
  window: { since: string; until: string; timeZone: string };
  estimate: string;
  totals: {
    humanPrompts: number;
    originCounts: Record<string, number>;
    estimatedActiveMinutes: number;
    activeMinutesByDay: Record<string, number>;
    sessionsRead: number;
    sessionsSkipped: number;
  };
  projects: ProjectReport[];
  patterns: {
    promptSample: { used: number; total: number };
    promptClusters: PromptCluster[];
    commandSequences: SequenceStat[];
  };
  skipped: SkippedSession[];
}

const MAX_CLUSTERED_PROMPTS = 2000;

/** Keeps at most `limit` items, evenly spaced, so late sessions are represented too. */
function sampleEvenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) {
    return items;
  }
  return Array.from(
    { length: limit },
    (_, index) => items[Math.floor((index * items.length) / limit)] as T
  );
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim();
  if (max <= 0) {
    return '(hidden)';
  }
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function increment(record: Record<string, number>, key: string, by = 1) {
  record[key] = (record[key] ?? 0) + by;
}

function top<T extends string>(counts: Map<T, number>, limit: number) {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([signature, count]) => ({ signature, count }));
}

function buildWorkspace(
  sessions: LoadedSession[],
  prs: PrOutcome[],
  options: ReportOptions
): { report: WorkspaceReport; blocks: Block[]; humanTimes: number[] } {
  const first = sessions[0];
  const humanEvents = sessions
    .flatMap((session) => session.activity.prompts)
    .filter((prompt) => prompt.origin === 'HUMAN')
    .sort((a, b) => a.at - b.at);
  const humanTimes = humanEvents.map((event) => event.at);
  const blocks = buildBlocks(humanTimes, options.gapMinutes, options.tailMinutes);
  const otherPromptCounts: Record<string, number> = {};
  const toolCounts: Record<string, number> = {};
  const commands = new Map<string, number>();
  let turns = 0;
  let assistantMessages = 0;
  const turnList: { workspaceId: string; signatures: string[] }[] = [];
  for (const session of sessions) {
    for (const prompt of session.activity.prompts) {
      if (prompt.origin !== 'HUMAN') {
        increment(otherPromptCounts, prompt.origin);
      }
    }
    for (const [name, count] of Object.entries(session.activity.toolCounts)) {
      increment(toolCounts, name, count);
    }
    for (const turn of session.activity.turns) {
      turnList.push({ workspaceId: session.workspaceId, signatures: turn.signatures });
      for (const signature of turn.signatures) {
        commands.set(signature, (commands.get(signature) ?? 0) + 1);
      }
    }
    turns += session.activity.turns.length;
    assistantMessages += session.activity.assistantMessages;
  }
  return {
    humanTimes,
    blocks,
    report: {
      workspaceId: first?.workspaceId ?? '',
      name: first?.workspaceName ?? '',
      sessions: sessions.length,
      humanPrompts: humanEvents.map((event) => ({
        at: new Date(event.at).toISOString(),
        text: truncate(event.text, options.promptChars),
      })),
      otherPromptCounts,
      estimatedActiveMinutes: totalMinutes(blocks),
      blocks: blocks.length,
      turns,
      assistantMessages,
      toolCounts,
      topCommands: top(commands, options.top),
      topSequences: recurringSequences(turnList, {
        minCount: options.minRepeat,
        limit: options.top,
      }),
      pullRequests: prs,
    },
  };
}

export function buildReport(
  loaded: LoadedSession[],
  skipped: SkippedSession[],
  prsByWorkspace: Map<string, PrOutcome[]>,
  options: ReportOptions
): Report {
  const byProject = new Map<string, Map<string, LoadedSession[]>>();
  for (const session of loaded) {
    const workspaces = byProject.get(session.projectId) ?? new Map<string, LoadedSession[]>();
    workspaces.set(session.workspaceId, [...(workspaces.get(session.workspaceId) ?? []), session]);
    byProject.set(session.projectId, workspaces);
  }

  const allHumanTimes: number[] = [];
  const originCounts: Record<string, number> = {};
  const samples: PromptSample[] = [];
  const allTurns: { workspaceId: string; signatures: string[] }[] = [];
  const projects: ProjectReport[] = [];
  const hasActivity = (session: LoadedSession) =>
    session.activity.prompts.length > 0 || session.activity.turns.length > 0;

  for (const [projectId, workspaces] of byProject) {
    const workspaceReports: WorkspaceReport[] = [];
    let projectName = '';
    for (const [workspaceId, sessions] of workspaces) {
      const active = sessions.filter(hasActivity);
      if (active.length === 0) {
        continue;
      }
      projectName = active[0]?.projectName ?? projectName;
      const built = buildWorkspace(active, prsByWorkspace.get(workspaceId) ?? [], options);
      workspaceReports.push(built.report);
      allHumanTimes.push(...built.humanTimes);
      for (const session of active) {
        for (const prompt of session.activity.prompts) {
          increment(originCounts, prompt.origin satisfies PromptOrigin);
          if (prompt.origin === 'HUMAN') {
            samples.push({ text: prompt.text, workspaceId, at: prompt.at });
          }
        }
        for (const turn of session.activity.turns) {
          allTurns.push({ workspaceId, signatures: turn.signatures });
        }
      }
    }
    if (workspaceReports.length > 0) {
      workspaceReports.sort((a, b) => b.estimatedActiveMinutes - a.estimatedActiveMinutes);
      projects.push({
        projectId,
        name: projectName,
        estimatedActiveMinutes: workspaceReports.reduce((s, w) => s + w.estimatedActiveMinutes, 0),
        humanPrompts: workspaceReports.reduce((s, w) => s + w.humanPrompts.length, 0),
        workspaces: workspaceReports,
      });
    }
  }
  projects.sort((a, b) => b.estimatedActiveMinutes - a.estimatedActiveMinutes);

  // Blocks across all workspaces, so parallel work is not double counted.
  const overall = buildBlocks(allHumanTimes, options.gapMinutes, options.tailMinutes);
  const activeMinutesByDay: Record<string, number> = {};
  for (const block of overall) {
    // Split blocks that cross local midnight so each day gets its own share.
    const blockEnd = block.start + block.minutes * 60_000;
    let cursor = block.start;
    while (cursor < blockEnd) {
      const next = Math.min(blockEnd, startOfNextLocalDay(cursor, options.timeZone));
      increment(
        activeMinutesByDay,
        localDay(cursor, options.timeZone),
        Math.round((next - cursor) / 60_000)
      );
      cursor = next;
    }
  }
  const sampled = sampleEvenly(
    [...samples].sort((a, b) => a.at - b.at),
    MAX_CLUSTERED_PROMPTS
  );

  return {
    window: {
      since: new Date(options.window.start).toISOString(),
      until: new Date(options.window.end).toISOString(),
      timeZone: options.timeZone,
    },
    estimate: `Active time is an estimate: human prompt times grouped with a ${options.gapMinutes}-minute gap plus a ${options.tailMinutes}-minute tail per block. It cannot tell waiting, reading or being away apart.`,
    totals: {
      humanPrompts: originCounts.HUMAN ?? 0,
      originCounts,
      estimatedActiveMinutes: totalMinutes(overall),
      activeMinutesByDay,
      sessionsRead: loaded.length,
      sessionsSkipped: skipped.length,
    },
    projects,
    patterns: {
      promptSample: { used: sampled.length, total: samples.length },
      promptClusters: clusterPrompts(sampled, {
        threshold: options.clusterThreshold,
        minCount: options.minRepeat,
        limit: options.top,
      }).map((cluster) => ({
        ...cluster,
        example: truncate(cluster.example, options.promptChars),
      })),
      commandSequences: recurringSequences(allTurns, {
        minCount: options.minRepeat,
        limit: options.top,
      }),
    },
    skipped,
  };
}
