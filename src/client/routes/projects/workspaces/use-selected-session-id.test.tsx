// @vitest-environment jsdom
import { act, StrictMode, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSelectedSessionId } from './use-selected-session-id';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

let selection: ReturnType<typeof useSelectedSessionId> | undefined;
const committed: (string | null)[] = [];

function Probe({
  ids,
  requested = null,
  navigationKey,
  onLinkedSession,
}: {
  ids: string[];
  requested?: string | null;
  navigationKey?: string;
  onLinkedSession?: () => void;
}) {
  // A new array every render, as callers that map their session list build it.
  selection = useSelectedSessionId(
    'ws',
    ids[0] ?? null,
    [...ids],
    requested,
    onLinkedSession,
    navigationKey
  );
  const selected = selection.selectedDbSessionId;
  useLayoutEffect(() => {
    committed.push(selected);
  });
  return <output>{selected}</output>;
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  localStorage.clear();
  committed.length = 0;
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
});

function shown() {
  return container.querySelector('output')?.textContent ?? null;
}

describe('useSelectedSessionId', () => {
  it('keeps the chosen session across list refetches and settles a new one once listed', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      await act(() => root.render(<Probe ids={['a', 'b']} />));
      expect(shown()).toBe('a');

      await act(() => selection?.setSelectedDbSessionId('b'));
      await act(() => root.render(<Probe ids={['a', 'b']} />));
      expect(shown()).toBe('b');

      // A new chat is selected before the session list includes it.
      await act(() => selection?.setSelectedDbSessionId('new'));
      await act(() => root.render(<Probe ids={['a', 'b']} />));
      expect(shown()).toBe('new');
      await act(() => root.render(<Probe ids={['a', 'b', 'new']} />));
      expect(shown()).toBe('new');

      // Once listed it is an ordinary selection: removing it falls back at once.
      await act(() => root.render(<Probe ids={['a', 'b']} />));
      expect(shown()).toBe('a');
      expect(committed).not.toContain(null);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('never commits a session the list no longer has', async () => {
    await act(() => root.render(<Probe ids={['a', 'b']} />));
    await act(() => selection?.setSelectedDbSessionId('b'));
    await act(() => root.render(<Probe ids={['a', 'b']} />));
    committed.length = 0;

    await act(() => root.render(<Probe ids={['a']} />));

    expect(committed).toEqual(['a']);
  });

  it('calls the linked-session callback once per followed link', async () => {
    const first = vi.fn();
    await act(() =>
      root.render(
        <Probe ids={['a', 'b']} requested="b" navigationKey="one" onLinkedSession={first} />
      )
    );
    expect(shown()).toBe('b');
    expect(first).toHaveBeenCalledOnce();

    // Re-renders with a new callback, a new list array or a different choice
    // are not new links.
    const second = vi.fn();
    await act(() =>
      root.render(
        <Probe ids={['a', 'b']} requested="b" navigationKey="one" onLinkedSession={second} />
      )
    );
    await act(() => selection?.setSelectedDbSessionId('a'));
    await act(() =>
      root.render(
        <Probe ids={['a', 'b']} requested="b" navigationKey="one" onLinkedSession={second} />
      )
    );
    expect(shown()).toBe('a');
    expect(first).toHaveBeenCalledOnce();
    expect(second).not.toHaveBeenCalled();

    // The same link from a new navigation is followed again.
    await act(() =>
      root.render(
        <Probe ids={['a', 'b']} requested="b" navigationKey="two" onLinkedSession={second} />
      )
    );
    expect(shown()).toBe('b');
    expect(second).toHaveBeenCalledOnce();
    expect(localStorage.getItem('workspace-selected-session-ws')).toBe('b');
  });

  it('waits for the linked session to be listed before calling back', async () => {
    const linked = vi.fn();
    await act(() =>
      root.render(<Probe ids={[]} requested="b" navigationKey="one" onLinkedSession={linked} />)
    );
    expect(shown()).toBe('b');
    expect(linked).not.toHaveBeenCalled();

    await act(() =>
      root.render(
        <Probe ids={['a', 'b']} requested="b" navigationKey="one" onLinkedSession={linked} />
      )
    );
    expect(linked).toHaveBeenCalledOnce();
  });

  it('calls back once under StrictMode', async () => {
    const linked = vi.fn();
    await act(() =>
      root.render(
        <StrictMode>
          <Probe ids={['a', 'b']} requested="b" navigationKey="one" onLinkedSession={linked} />
        </StrictMode>
      )
    );
    expect(linked).toHaveBeenCalledOnce();
  });
});
