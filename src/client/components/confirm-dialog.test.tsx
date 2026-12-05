// @vitest-environment jsdom

import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Card } from '@/components/ui/card';
import { ConfirmDialog } from './confirm-dialog';

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(children: ReactNode) {
  await act(() => root.render(children));
}

describe('ConfirmDialog', () => {
  function renderDialog(props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    const view = render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Delete agent?"
        description="This cannot be undone."
        confirmText="Delete"
        variant="destructive"
        onConfirm={onConfirm}
        {...props}
      />
    );
    return { view, onOpenChange, onConfirm };
  }

  function dialogButton(name: string): HTMLButtonElement {
    const match = [...document.body.querySelectorAll('button')].find(
      (element) => element.textContent === name
    );
    if (!match) {
      throw new Error(`No ${name} button`);
    }
    return match;
  }

  function pressEscape() {
    const dialog = document.body.querySelector('[role=alertdialog]');
    if (!dialog) {
      throw new Error('No dialog open');
    }
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  it('runs onConfirm without closing, and closes on Escape when idle', async () => {
    const { view, onOpenChange, onConfirm } = renderDialog();
    await view;
    await act(() => dialogButton('Delete').click());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    await act(() => pressEscape());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('keeps the label beside the spinner and refuses to close while pending', async () => {
    const { view, onOpenChange } = renderDialog({ isPending: true, pendingText: 'Deleting…' });
    await view;
    const confirm = dialogButton('Deleting…');
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.querySelector('[data-slot=spinner]')).not.toBeNull();
    expect(dialogButton('Cancel').disabled).toBe(true);
    await act(() => pressEscape());
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('renders extra body content and a secondary action', async () => {
    const onRetry = vi.fn();
    const { view } = renderDialog({
      children: <p>Two child workspaces stay active.</p>,
      secondaryAction: { label: 'Retry', onClick: onRetry },
    });
    await view;
    expect(document.body.textContent).toContain('Two child workspaces stay active.');
    await act(() => dialogButton('Retry').click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not bubble dialog clicks to the component that rendered it', async () => {
    const onParentClick = vi.fn();
    await render(
      // A clickable Kanban card renders the archive dialog this way.
      <Card onClick={onParentClick}>
        <ConfirmDialog
          open
          onOpenChange={vi.fn()}
          title="Archive workspace?"
          description="Running agents stop."
          onConfirm={vi.fn()}
        />
      </Card>
    );
    await act(() => dialogButton('Continue').click());
    expect(onParentClick).not.toHaveBeenCalled();
  });
});
