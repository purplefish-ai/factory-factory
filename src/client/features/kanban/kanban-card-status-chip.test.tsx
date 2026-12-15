import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import type {
  WorkspaceStatusReason,
  WorkspaceStatusReasonTone,
} from '@/shared/workspace-status-reason';
import { KanbanStatusChip } from './kanban-card-status-chip';

function renderChip(statusReason: WorkspaceStatusReason): string {
  return renderToStaticMarkup(createElement(KanbanStatusChip, { statusReason }));
}

describe('KanbanStatusChip', () => {
  it('renames the waiting-for-CI reason to CI Running', () => {
    const markup = renderChip({
      code: 'WAITING_FOR_CI',
      label: 'Waiting for CI',
      tone: 'waiting',
      needsUser: false,
    });

    expect(markup).toContain('CI Running');
    expect(markup).not.toContain('Waiting for CI');
  });

  it.each([
    ['neutral', 'bg-muted'],
    ['working', 'bg-working/10'],
    ['waiting', 'bg-info/10'],
    ['attention', 'bg-attention-accent/15'],
    ['success', 'bg-success/10'],
    ['danger', 'bg-destructive/10'],
  ] satisfies [WorkspaceStatusReasonTone, string][])(
    'maps the %s tone to the shared status chip treatment',
    (tone, expectedClass) => {
      const markup = renderChip({
        code: 'IDLE',
        label: 'Ready',
        tone,
        needsUser: false,
      });

      expect(markup).toContain(expectedClass);
    }
  );

  it.each([
    ['NEEDS_ANSWER', 'user_question'],
    ['NEEDS_PERMISSION', 'permission_request'],
    ['NEEDS_PLAN_APPROVAL', 'plan_approval'],
  ] as const)('shows the %s request icon used by the prompt and sidebar', (code, type) => {
    const markup = renderChip({ code, label: 'Needs you', tone: 'attention', needsUser: true });
    const icon = renderToStaticMarkup(
      createElement(PendingRequestIcon, { type, className: 'size-2.5' })
    );
    const path = /<path d="([^"]+)"/.exec(icon)?.[1];
    expect(path).toBeDefined();
    expect(markup).toContain(path);
  });

  it('shows the action icon even for a successful PR needing a decision', () => {
    const markup = renderChip({
      code: 'READY_TO_MERGE',
      label: 'Ready to merge',
      tone: 'success',
      needsUser: true,
    });
    expect(markup).toContain('text-attention');
    expect(markup).toContain('dark:bg-attention/10');
    expect(markup).toContain('<svg');
  });
});
