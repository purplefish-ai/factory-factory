import { describe, expect, it } from 'vitest';
import { classifyUserMessage } from './origin';

const origins = (text: string, flags = {}) =>
  classifyUserMessage(text, flags).map((segment) => segment.origin);

describe('classifyUserMessage', () => {
  it('treats plain text as a human prompt', () => {
    expect(classifyUserMessage('please fix the sidebar')).toEqual([
      { origin: 'HUMAN', text: 'please fix the sidebar' },
    ]);
  });

  it('recognizes mail wakes', () => {
    const wake =
      'You have workspace mail (revision 3). Use list_mail to inspect summaries.\n\n<!-- workspace-mail-wake-abc:3 -->';
    expect(origins(wake)).toEqual(['MAIL_WAKE']);
  });

  it('keeps human text next to a mail wake', () => {
    const wake =
      'You have workspace mail (revision 3). Use list_mail.\n\n<!-- workspace-mail-wake-abc:3 -->';
    expect(origins(`do the thing\n\n${wake}`)).toEqual(['MAIL_WAKE', 'HUMAN']);
  });

  it('recognizes child workspace context, with or without a system reminder', () => {
    const context = '## Child Workspace Context\nYou are working in a child workspace.\nTask text';
    expect(origins(context)).toEqual(['CHILD_CONTEXT']);
    expect(origins(`<system-reminder>\nrules\n</system-reminder>${context}`)).toEqual([
      'INJECTED',
      'CHILD_CONTEXT',
    ]);
  });

  it('recognizes compaction summaries by text and by flag', () => {
    expect(
      origins('This session is being continued from a previous conversation that ran out.')
    ).toEqual(['COMPACTION']);
    expect(origins('anything', { isCompactSummary: true })).toEqual(['COMPACTION']);
  });

  it('recognizes a PR event alone', () => {
    expect(origins('<!-- factory-factory-pr-event:d1 -->{"state":"open"}')).toEqual(['PR_EVENT']);
  });

  it('splits a PR event appended to human text', () => {
    const text = 'looks good, merge it\n<!-- factory-factory-pr-event:d1 -->{"ci":"failed"}';
    expect(classifyUserMessage(text)).toEqual([
      { origin: 'PR_EVENT', text: '' },
      { origin: 'HUMAN', text: 'looks good, merge it' },
    ]);
  });

  it('keeps human text that follows a PR event section', () => {
    const text = '<!-- factory-factory-pr-event:d1 -->{"x":1}\n\nthen update the docs';
    expect(classifyUserMessage(text)).toEqual([
      { origin: 'PR_EVENT', text: '' },
      { origin: 'HUMAN', text: 'then update the docs' },
    ]);
  });

  it('splits several PR events around human text', () => {
    const text =
      'first\n<!-- factory-factory-pr-event:a -->{}\n\nsecond\n<!-- factory-factory-pr-event:b -->{}';
    const result = classifyUserMessage(text);
    expect(result.filter((segment) => segment.origin === 'PR_EVENT')).toHaveLength(2);
    expect(result.filter((segment) => segment.origin === 'HUMAN').map((s) => s.text)).toEqual([
      'first\n\nsecond',
    ]);
  });

  it('marks meta entries, slash-command tags, interrupts and entry origins as injected', () => {
    expect(origins('hello', { isMeta: true })).toEqual(['INJECTED']);
    expect(origins('<command-name>/clear</command-name>')).toEqual(['INJECTED']);
    expect(origins('[Request interrupted by user]')).toEqual(['INJECTED']);
    expect(origins('background done', { originKind: 'task-notification' })).toEqual(['INJECTED']);
  });

  it('does not trust origin.kind human on its own', () => {
    const wake =
      'You have workspace mail (revision 3). Use list_mail.\n\n<!-- workspace-mail-wake-abc:3 -->';
    expect(origins(wake, { originKind: 'human' })).toEqual(['MAIL_WAKE']);
    expect(origins('fix it', { originKind: 'human' })).toEqual(['HUMAN']);
  });

  it('marks workspace notifications as injected', () => {
    const text =
      '[Message from parent workspace "x"]: please look\n\n<!-- factory-factory-workspace-notification:n1 -->';
    expect(classifyUserMessage(text)).toEqual([
      { origin: 'INJECTED', text: '', detail: 'workspace-notification' },
    ]);
  });

  it('counts each batched workspace notification', () => {
    const one =
      '[Message from child workspace "x"]: hi\n\n<!-- factory-factory-workspace-notification:n1 -->';
    const two = one.replace('n1', 'n2');
    expect(origins(`${one}\n\n${two}`)).toEqual(['INJECTED', 'INJECTED']);
  });

  it('returns nothing for empty text', () => {
    expect(classifyUserMessage('  \n ')).toEqual([]);
  });
});
