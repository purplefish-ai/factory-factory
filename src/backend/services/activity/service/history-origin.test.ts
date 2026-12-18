import { describe, expect, it } from 'vitest';
import { classifyHistoryUserMessage } from './history-origin';

const origins = (text: string) => classifyHistoryUserMessage(text).map((s) => s.origin);

describe('classifyHistoryUserMessage', () => {
  it('treats plain text as the user', () => {
    expect(classifyHistoryUserMessage('  fix the flaky test ')).toEqual([
      { origin: 'HUMAN', text: 'fix the flaky test' },
    ]);
  });

  it('recognises mail wakes, in both the full and bare forms', () => {
    const wake =
      'You have workspace mail (revision 3). Use list_mail.\n\n<!-- workspace-mail-wake-abc:3 -->';
    expect(origins(wake)).toEqual(['MAIL']);
    expect(origins('<!-- workspace-mail-wake-abc:3 -->')).toEqual(['MAIL']);
  });

  it('recognises legacy workspace notifications as mail', () => {
    const text =
      '[Message from child workspace "x"]: done\n\n<!-- factory-factory-workspace-notification:n1 -->';
    expect(origins(text)).toEqual(['MAIL']);
  });

  it('splits a PR event appended to the user text into two segments', () => {
    const text =
      'please look at this\n\n<!-- factory-factory-pr-event:d1 -->\nCI failed: lint\n\nthanks';
    expect(classifyHistoryUserMessage(text).map((s) => s.origin)).toEqual(['PR_EVENT', 'HUMAN']);
    expect(classifyHistoryUserMessage(text)[1]?.text).toContain('please look at this');
  });

  it('keeps no user text from a child workspace first prompt', () => {
    expect(
      classifyHistoryUserMessage('## Child Workspace Context\nYou are working\n\nDo X')
    ).toEqual([{ origin: 'CHILD_CONTEXT', text: '' }]);
  });

  it('drops compaction summaries, interrupts, reminders-only and injected tags', () => {
    expect(
      origins('This session is being continued from a previous conversation. Summary...')
    ).toEqual(['INJECTED']);
    expect(origins('[Request interrupted by user for tool use]')).toEqual(['INJECTED']);
    expect(origins('<system-reminder>be careful</system-reminder>')).toEqual([]);
    expect(origins('<command-name>/compact</command-name>')).toEqual(['INJECTED']);
    expect(origins('# AGENTS.md instructions for /repo\n...')).toEqual(['INJECTED']);
  });

  it('removes system reminders but keeps the user text around them', () => {
    expect(
      classifyHistoryUserMessage('<system-reminder>x</system-reminder>\nreal request')
    ).toEqual([{ origin: 'HUMAN', text: 'real request' }]);
  });
});
