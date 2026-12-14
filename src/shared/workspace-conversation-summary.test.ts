import { describe, expect, it } from 'vitest';
import {
  WorkspaceConversationSummarySchema,
  WorkspaceMetadataResultSchema,
  validateWorkspaceAction,
} from './workspace-conversation-summary';

const decision = {
  kind: 'decision',
  text: 'Choose the export format',
  evidence: 'Select CSV or PDF.',
} as const;
const final = 'The export is ready. Select CSV or PDF.';
describe('workspace action validation', () => {
  it('requires exact support in the final reply and drops the excerpt', () => {
    expect(validateWorkspaceAction(decision, final)).toEqual({
      kind: 'decision',
      text: decision.text,
    });
    expect(validateWorkspaceAction({ ...decision, kind: 'recovery' }, final)).toEqual({
      kind: 'recovery',
      text: decision.text,
    });
    expect(validateWorkspaceAction(decision, 'Exported as CSV.')).toBeNull();
  });
  it.each([
    null,
    undefined,
    {},
    { ...decision, evidence: ' ' },
    { ...decision, evidence: '?' },
    { ...decision, text: 'Want me to make a chart?' },
    { ...decision, text: 'Would you like to see a demo?' },
    { ...decision, text: 'Confirm password example' },
    { ...decision, text: 'Use ghp_exampleOnly123?' },
    { ...decision, text: 'more than ten words in this very long request for a choice' },
    { ...decision, text: 'a'.repeat(121) },
    { ...decision, text: 'Line one\nLine two' },
    { ...decision, text: 'Run `git status`' },
  ])('rejects unsupported or unsafe suggestions %o', (value) => {
    expect(validateWorkspaceAction(value, final)).toBeNull();
  });
  it('rejects a long enough excerpt without enough letters or digits', () => {
    const evidence = '... A? ...';
    expect(validateWorkspaceAction({ ...decision, evidence }, evidence)).toBeNull();
  });
  it('keeps conditional confirmation requests', () => {
    const evidence = 'If you want to proceed, confirm the branch name.';
    expect(validateWorkspaceAction({ ...decision, evidence }, evidence)).toBeTruthy();
  });
  it('keeps a choice between two options', () => {
    const evidence = 'Do you want a CSV or PDF export?';
    expect(validateWorkspaceAction({ ...decision, evidence }, evidence)?.text).toBe(decision.text);
  });
  it('drops an optional follow-up despite an exact quote', () => {
    const reply = 'Done. Would you like me to generate a chart?';
    expect(
      validateWorkspaceAction({ ...decision, evidence: reply, text: 'Generate a chart?' }, reply)
    ).toBeNull();
  });
  it.each([
    { ...decision, text: 'a'.repeat(121) },
    { ...decision, evidence: '' },
  ])('preserves a valid summary when the provider suggests an unusable action %#', (action) => {
    const response = WorkspaceMetadataResultSchema.required({ action: true }).parse({
      title: 'Export',
      branch: 'export',
      summary: 'Created export',
      sidebarSummary: 'Export',
      action,
    });
    expect(response.summary).toBe('Created export');
    expect(validateWorkspaceAction(response.action, final)).toBeNull();
  });
  it('keeps legacy summaries valid and never serializes proposed actions as general metadata', () => {
    const metadata = {
      title: 'Export',
      branch: 'export',
      summary: 'Created export',
      sidebarSummary: 'Export',
    };
    expect(WorkspaceMetadataResultSchema.parse(metadata)).toEqual(metadata);
    const stored = WorkspaceConversationSummarySchema.parse({
      ...metadata,
      action: decision,
      generatedAt: '2026-10-10T10:00:00Z',
      sourceSessionId: 's',
      sourceMessageId: 'm',
    });
    expect(stored).not.toHaveProperty('action');
  });
});
