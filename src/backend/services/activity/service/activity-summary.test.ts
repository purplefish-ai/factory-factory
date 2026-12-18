import { describe, expect, it } from 'vitest';
import { startOfLocalDay } from '@/shared/activity-time';
import { buildSummary, type SummaryLiveWorkspace } from './activity-summary';

const MIN = 60_000;
const NY = 'America/New_York';

function base() {
  return {
    timeZone: NY,
    // Local days 2026-03-07 to 2026-03-09, spanning the US spring-forward on the 8th.
    window: { start: startOfLocalDay('2026-03-07', NY), end: startOfLocalDay('2026-03-10', NY) },
    prompts: [] as Parameters<typeof buildSummary>[0]['prompts'],
    turns: [] as Parameters<typeof buildSummary>[0]['turns'],
    live: [] as SummaryLiveWorkspace[],
    snapshots: [] as Parameters<typeof buildSummary>[0]['snapshots'],
    projectNames: new Map([['p1', 'One']]),
    firstPrompts: new Map<string, string>(),
    truncated: false,
  };
}

const at = (iso: string) => Date.parse(iso);

describe('buildSummary', () => {
  it('groups by local day, not UTC day', () => {
    const input = base();
    // 23:30 local on the 7th is 04:30Z on the 8th (UTC-5); 00:30 local on the 8th is 05:30Z.
    input.prompts = [
      {
        workspaceId: 'w1',
        projectId: 'p1',
        origin: 'HUMAN',
        createdAt: at('2026-03-08T04:30:00Z'),
      },
      {
        workspaceId: 'w1',
        projectId: 'p1',
        origin: 'HUMAN',
        createdAt: at('2026-03-08T05:30:00Z'),
      },
      { workspaceId: 'w1', projectId: 'p1', origin: 'MAIL', createdAt: at('2026-03-08T05:31:00Z') },
    ];
    const result = buildSummary(input);
    expect(result.days.map((day) => [day.date, day.humanPrompts])).toEqual([
      ['2026-03-07', 1],
      ['2026-03-08', 1],
      ['2026-03-09', 0],
    ]);
    expect(result.days[1]?.otherPrompts).toEqual({ MAIL: 1 });
    expect(result.totals.humanPrompts).toBe(2);
  });

  it('lists a day for every local date in the window, including the 23-hour DST day', () => {
    const result = buildSummary(base());
    expect(result.days.map((day) => day.date)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('estimates active time per project and day and states the method', () => {
    const input = base();
    const start = at('2026-03-09T14:00:00Z');
    input.prompts = [
      { workspaceId: 'w1', projectId: 'p1', origin: 'HUMAN', createdAt: start },
      { workspaceId: 'w1', projectId: 'p1', origin: 'HUMAN', createdAt: start + 10 * MIN },
      { workspaceId: 'w2', projectId: 'p2', origin: 'HUMAN', createdAt: start + 5 * MIN },
    ];
    const result = buildSummary(input);
    const day = result.days.find((entry) => entry.date === '2026-03-09');
    // p1: 0 to 10 + 5 tail = 15; p2: one prompt = 5; all together: 0 to 10 + 5 = 15, not 20.
    expect(day?.estimatedActiveMinutes).toBe(15);
    expect(day?.projects).toEqual([
      { projectId: 'p1', projectName: 'One', humanPrompts: 2, estimatedActiveMinutes: 15 },
      { projectId: 'p2', projectName: null, humanPrompts: 1, estimatedActiveMinutes: 5 },
    ]);
    expect(result.method).toMatch(/ESTIMATE/);
    expect(result.method).toMatch(/30 minutes/);
  });

  it('counts workspaces created, finished and archived and merged PRs', () => {
    const input = base();
    input.live = [
      {
        workspaceId: 'w1',
        name: 'Live one',
        projectId: 'p1',
        createdAt: at('2026-03-07T15:00:00Z'),
        doneAt: at('2026-03-09T15:00:00Z'),
        prs: [{ state: 'MERGED' }],
      },
    ];
    input.snapshots = [
      {
        workspaceId: 'w2',
        projectId: 'p1',
        projectName: 'One',
        name: 'Archived one',
        createdAt: at('2026-03-06T15:00:00Z'),
        archivedAt: at('2026-03-08T15:00:00Z'),
        prFacts: [
          { url: 'https://example.test/pr/1', state: 'MERGED' },
          { url: 'https://example.test/pr/2', state: 'CLOSED' },
        ],
      },
    ];
    const result = buildSummary(input);
    const byDate = Object.fromEntries(result.days.map((day) => [day.date, day]));
    expect(byDate['2026-03-07']).toMatchObject({ workspacesCreated: 1, prsOnNewWorkspaces: 1 });
    expect(byDate['2026-03-08']).toMatchObject({
      workspacesArchived: 1,
      workspacesFinished: 1,
      prsMerged: 1,
    });
    expect(byDate['2026-03-09']).toMatchObject({ workspacesFinished: 1, prsMerged: 1 });
    expect(result.totals).toMatchObject({
      workspacesCreated: 1,
      workspacesArchived: 1,
      workspacesFinished: 2,
      prsMerged: 2,
    });
  });

  it('counts turns by outcome and treats an unfinished turn as OPEN', () => {
    const input = base();
    const startedAt = at('2026-03-09T15:00:00Z');
    input.turns = [
      { projectId: 'p1', startedAt, outcome: 'COMPLETED' },
      { projectId: 'p1', startedAt, outcome: 'COMPLETED' },
      { projectId: 'p1', startedAt, outcome: 'FAILED' },
      { projectId: 'p1', startedAt, outcome: null },
    ];
    expect(buildSummary(input).totals.turns).toEqual({
      total: 4,
      byOutcome: { COMPLETED: 2, FAILED: 1, OPEN: 1 },
    });
  });

  it('bounds the workspace list and excerpts, and reports what it omitted', () => {
    const input = base();
    const when = at('2026-03-09T15:00:00Z');
    for (let index = 0; index < 60; index += 1) {
      input.prompts.push({
        workspaceId: `w${String(index).padStart(2, '0')}`,
        projectId: 'p1',
        origin: 'HUMAN',
        createdAt: when + index * MIN,
      });
    }
    input.firstPrompts.set('w00', `${'x'.repeat(500)}\n second line`);
    const result = buildSummary(input);
    expect(result.workspaces).toHaveLength(50);
    expect(result.workspacesOmitted).toBe(10);
    const first = result.workspaces.find((workspace) => workspace.workspaceId === 'w00');
    expect(first?.firstHumanPromptExcerpt?.length).toBeLessThanOrEqual(161);
    expect(first?.firstHumanPromptExcerpt).not.toContain('\n');
    expect(result.workspaces[0]?.name).toBeNull();
  });

  it('ignores prompts outside the window', () => {
    const input = base();
    input.prompts = [
      {
        workspaceId: 'w1',
        projectId: 'p1',
        origin: 'HUMAN',
        createdAt: at('2026-02-01T00:00:00Z'),
      },
    ];
    expect(buildSummary(input).totals.humanPrompts).toBe(0);
  });
});
