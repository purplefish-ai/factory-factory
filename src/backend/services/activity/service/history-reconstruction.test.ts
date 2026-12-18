import { describe, expect, it } from 'vitest';
import type { HistoryMessage } from '@/shared/acp-protocol';
import { originOfInitialInstruction, reconstructFromHistory } from './history-reconstruction';

const ctx = {
  sessionId: 's1',
  workspaceId: 'w1',
  projectId: 'p1',
  creationSource: 'MANUAL',
  firstSession: true,
  since: new Date('2026-01-01T00:00:00Z'),
  textCertain: true,
};
const at = (minutes: number) => new Date(Date.UTC(2026, 5, 1, 0, minutes)).toISOString();
const user = (minutes: number, content: string): HistoryMessage => ({
  type: 'user',
  content,
  timestamp: at(minutes),
});
const assistant = (minutes: number): HistoryMessage => ({
  type: 'assistant',
  content: 'ASSISTANT SECRET OUTPUT',
  timestamp: at(minutes),
});
const bash = (minutes: number, command: string): HistoryMessage => ({
  type: 'tool_use',
  content: '',
  toolName: 'Bash',
  toolId: `t${minutes}`,
  toolInput: { command },
  timestamp: at(minutes),
});

describe('reconstructFromHistory', () => {
  it('rebuilds prompts by origin and turns with command signatures, marked reconstructed', () => {
    const wake = 'You have workspace mail (revision 1). x\n\n<!-- workspace-mail-wake-a:1 -->';
    const { prompts, turns } = reconstructFromHistory(
      [
        user(0, 'fix the flaky test'),
        bash(1, 'pnpm test && git status'),
        assistant(2),
        user(10, wake),
        assistant(11),
        user(20, '<system-reminder>x</system-reminder>'),
      ],
      ctx
    );
    expect(prompts.map((p) => [p.origin, p.text, p.reconstructed])).toEqual([
      ['HUMAN', 'fix the flaky test', true],
      ['MAIL', 'mail', true],
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.row).toMatchObject({
      commandSigs: ['pnpm test', 'git status'],
      outcome: null,
      reconstructed: true,
    });
    expect(turns[0]?.row.endedAt?.toISOString()).toBe(at(2));
    expect(turns[0]?.promptRefs).toHaveLength(1);
  });

  it('never keeps assistant text or tool output', () => {
    const toolResult: HistoryMessage = {
      type: 'tool_result',
      content: 'TOOL SECRET OUTPUT',
      toolId: 't1',
      timestamp: at(1),
    };
    const { prompts, turns } = reconstructFromHistory(
      [user(0, 'go'), bash(1, 'pnpm test'), toolResult, assistant(2)],
      ctx
    );
    const stored = JSON.stringify({ prompts, turns });
    expect(stored).not.toContain('ASSISTANT SECRET OUTPUT');
    expect(stored).not.toContain('TOOL SECRET OUTPUT');
    expect(turns[0]?.row.endedAt?.toISOString()).toBe(at(2));
  });

  it('resolves the first instruction from how the workspace was created, only once', () => {
    const run = (creationSource: string) =>
      reconstructFromHistory([user(0, 'Do the task'), user(5, 'then this')], {
        ...ctx,
        creationSource,
      }).prompts.map((p) => p.origin);
    expect(run('MANUAL')).toEqual(['HUMAN', 'HUMAN']);
    expect(run('PERIODIC_TASK')).toEqual(['AUTOMATION', 'HUMAN']);
    expect(run('CHILD_WORKSPACE')).toEqual(['CHILD_CONTEXT', 'HUMAN']);
    expect(originOfInitialInstruction('EVENT_AGENT')).toBe('AUTOMATION');
  });

  it('skips history older than retention and keeps turn starts distinct', () => {
    const old = { ...user(0, 'old'), timestamp: '2025-01-01T00:00:00.000Z' };
    const { prompts, turns } = reconstructFromHistory([old, user(1, 'a'), { ...user(1, 'b') }], {
      ...ctx,
      firstSession: false,
    });
    expect(prompts.map((p) => p.text)).toEqual(['a', 'b']);
    expect(turns[0]?.row.startedAt.getTime()).toBeLessThan(turns[1]?.row.startedAt.getTime() ?? 0);
  });
});
