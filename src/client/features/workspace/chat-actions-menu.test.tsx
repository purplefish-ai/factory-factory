// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { createTestRoot, type TestRoot } from '@/test-utils/react-root';
import { ChatActionsMenu } from './chat-actions-menu';

let root: TestRoot;
let container: HTMLDivElement;
beforeEach(() => {
  // Tooltips reopen when focus returns to their trigger after a menu closes.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {
        // jsdom does no layout.
      }
      unobserve() {
        // jsdom does no layout.
      }
      disconnect() {
        // jsdom does no layout.
      }
    }
  );
  root = createTestRoot();
  container = root.container;
});
afterEach(async () => {
  await root.cleanup();
});

async function openMenu(props: {
  chatLabel: string | null;
  disabled?: boolean;
  onRename?: () => void;
}) {
  const onRestartSession = vi.fn();
  await act(() =>
    root.render(
      <TooltipProvider>
        <ChatActionsMenu {...props} onRestartSession={onRestartSession} />
      </TooltipProvider>
    )
  );
  await act(() =>
    container
      .querySelector('[aria-label="Chat actions"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  );
  const restart = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.startsWith('Restart agent')
  )!;
  return { restart, onRestartSession };
}

it('restarts the selected chat from the chat actions menu', async () => {
  const { restart, onRestartSession } = await openMenu({ chatLabel: 'Chat 2' });
  expect(document.body.textContent).toContain('Chat 2');
  await act(() => restart.click());
  expect(onRestartSession).toHaveBeenCalledOnce();
});

it.each([{ chatLabel: null }, { chatLabel: 'Chat 1', disabled: true }])(
  'disables Restart without a chat or while the tab bar is busy: %o',
  async (props) => {
    const { restart } = await openMenu(props);
    expect(restart.getAttribute('aria-disabled')).toBe('true');
  }
);

it('starts rename after the menu closes so its focus return cannot dismiss the editor', async () => {
  const renameStarted = Promise.withResolvers<boolean>();
  const onRename = vi.fn(() => {
    renameStarted.resolve(Boolean(document.querySelector('[role="menu"]')));
  });
  await openMenu({ chatLabel: 'Chat 1', onRename });
  const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes('Rename chat')
  )!;
  await act(() => rename.click());
  expect(await renameStarted.promise).toBe(false);
  expect(onRename).toHaveBeenCalledOnce();
});
