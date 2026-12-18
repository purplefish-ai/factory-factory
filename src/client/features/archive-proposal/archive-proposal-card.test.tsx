// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ArchiveProposalEditor } from './archive-proposal-card';
import { archiveProposalFixture } from './archive-proposal.fixture';

let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = '';
});

function render(onConfirm: Parameters<typeof ArchiveProposalEditor>[0]['onConfirm']) {
  return act(async () => {
    root.render(
      createElement(ArchiveProposalEditor, { proposal: archiveProposalFixture, onConfirm })
    );
  });
}
const click = (element: Element | null) =>
  act(async () => {
    element?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
const button = () => document.querySelector<HTMLButtonElement>('button:not([role="checkbox"])');

it('lists each workspace with its evidence and rejected IDs, and archives nothing until clicked', async () => {
  const onConfirm = vi.fn();
  await render(onConfirm);
  expect(document.body.textContent).toContain('Fix login redirect');
  expect(document.body.textContent).toContain(
    'Working tree is clean and every commit is on a remote.'
  );
  expect(document.body.textContent).toContain('ws-3: Has uncommitted changes.');
  expect(button()?.textContent).toBe('Archive 2 workspaces');
  expect(onConfirm).not.toHaveBeenCalled();
});

it('sends only ticked rows and shows per-workspace outcomes', async () => {
  const onConfirm = vi.fn().mockResolvedValue({
    results: [{ workspaceId: 'ws-1', outcome: 'skipped', reason: 'Has uncommitted changes.' }],
  });
  await render(onConfirm);
  await click(document.querySelector('[aria-label="Archive Tidy build scripts"]'));
  expect(button()?.textContent).toBe('Archive 1 workspace');
  await click(button());
  expect(onConfirm).toHaveBeenCalledWith(['ws-1']);
  expect(document.body.textContent).toContain('Skipped: Has uncommitted changes.');
  expect(button()).toBeNull();
});

it('shows a failed request and keeps the button', async () => {
  await render(vi.fn().mockRejectedValue(new Error('offline')));
  await click(button());
  expect(document.body.textContent).toContain('offline');
  expect(button()).not.toBeNull();
});
