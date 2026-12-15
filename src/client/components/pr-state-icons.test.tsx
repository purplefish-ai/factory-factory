// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PRState } from '@/shared/core';
import type { WorkspacePullRequest } from '@/shared/workspace-pr';
import { describePrStates, PrStateIcons } from './pr-state-icons';

beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
const container = document.createElement('div');
let root: ReturnType<typeof createRoot>;
function pr(state: PRState, number = 1): WorkspacePullRequest {
  return {
    id: String(number),
    url: `https://github.com/a/b/pull/${number}`,
    number,
    title: null,
    headRefName: null,
    baseRefName: null,
    state,
    reviewState: null,
    ciStatus: 'UNKNOWN',
    hasMergeConflict: false,
    syncedAt: null,
  };
}
function render(prs: WorkspacePullRequest[]) {
  root = createRoot(container);
  act(() => root.render(<PrStateIcons prs={prs} />));
}
afterEach(() => act(() => root.unmount()));
it.each([
  ['OPEN', 'Open'],
  ['DRAFT', 'Draft'],
  ['APPROVED', 'Approved'],
  ['CHANGES_REQUESTED', 'Changes requested'],
  ['MERGED', 'Merged'],
  ['CLOSED', 'Closed'],
  ['NONE', 'Syncing'],
] as const)(
  'shows a %s icon with its PRs and state as a tooltip, without a second text badge',
  (state, label) => {
    render([pr(state)]);
    expect(container.querySelector('[data-pr-state]')?.getAttribute('title')).toBe(`#1: ${label}`);
    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.textContent).not.toContain(label);
    expect(describePrStates([pr(state)])).toBe(`#1: ${label}`);
  }
);
it('shows every attached PR state, grouping matching states with a count', () => {
  const prs = [pr('OPEN', 1), pr('MERGED', 2), pr('OPEN', 3), pr('DRAFT', 4)];
  render(prs);
  const icons = [...container.querySelectorAll('[data-pr-state]')];
  expect(icons.map((i) => i.getAttribute('title'))).toEqual([
    '#1, #3: Open',
    '#2: Merged',
    '#4: Draft',
  ]);
  expect(icons[0]?.textContent).toBe('2');
  expect(describePrStates(prs)).toBe('#1, #3: Open; #2: Merged; #4: Draft');
});
it('numbers each PR beside its own state when asked', () => {
  root = createRoot(container);
  act(() => root.render(<PrStateIcons prs={[pr('OPEN', 12), pr('MERGED', 13)]} numbered />));
  const icons = [...container.querySelectorAll('[data-pr-state]')];
  expect(icons.map((i) => [i.getAttribute('title'), i.textContent])).toEqual([
    ['#12: Open', '#12'],
    ['#13: Merged', '#13'],
  ]);
});
it('shows no state when no PRs are attached', () => {
  render([]);
  expect(container.querySelector('[data-pr-state]')).toBeNull();
});
