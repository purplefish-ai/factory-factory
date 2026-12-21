// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ArchiveProposalCard, ArchiveProposalEditor } from './archive-proposal-card';
import { archiveProposalFixture } from './archive-proposal.fixture';

const { describeQuery, confirmMutation } = vi.hoisted(() => ({
  describeQuery: vi.fn(),
  confirmMutation: vi.fn(),
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({ workspace: { listForProject: { invalidate: vi.fn() } } }),
    chiefOfStaff: {
      describeArchive: { useQuery: (...args: unknown[]) => describeQuery(...args) },
      confirmArchive: { useMutation: () => ({ mutateAsync: confirmMutation }) },
    },
  },
}));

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
    'Working tree is clean and every commit is on a remote. Ignored files are not kept.'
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

it('states the idle threshold in the header', async () => {
  await render(vi.fn());
  expect(document.querySelector('section')?.textContent).toContain('idle for at least 14 days');
});

it('shows what the server describes and confirms only those IDs', async () => {
  // The tool result may have claimed other names; the card never sees them.
  describeQuery.mockReturnValue({
    error: null,
    isFetching: false,
    refetch: vi.fn(),
    data: {
      ...archiveProposalFixture,
      items: [{ ...archiveProposalFixture.items[0], name: 'Name from the server' }],
    },
  });
  confirmMutation.mockResolvedValue({ results: [] });
  await act(async () => {
    root.render(
      createElement(ArchiveProposalCard, {
        reference: { idleForDays: 14, workspaceIds: ['ws-1', 'ws-9'] },
      })
    );
  });
  expect(describeQuery).toHaveBeenCalledWith(
    { idleForDays: 14, workspaceIds: ['ws-1', 'ws-9'] },
    expect.anything()
  );
  expect(document.body.textContent).toContain('Name from the server');
  await click(button());
  expect(confirmMutation).toHaveBeenCalledWith({ workspaceIds: ['ws-1'], idleForDays: 14 });
});

it('reports a proposal the server could not describe', async () => {
  describeQuery.mockReturnValue({
    error: { message: 'offline' },
    isFetching: false,
    refetch: vi.fn(),
    data: undefined,
  });
  await act(async () => {
    root.render(
      createElement(ArchiveProposalCard, { reference: { idleForDays: 14, workspaceIds: ['ws-1'] } })
    );
  });
  expect(document.body.textContent).toContain("Couldn't load the archive proposal");
});
