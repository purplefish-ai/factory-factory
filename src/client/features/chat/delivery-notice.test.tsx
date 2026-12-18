// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DeliveryNotice } from './delivery-notice';
import type { PromptReview } from './pending-submissions';

it('shows one notice and requires a choice before starting without history', () => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const resume = vi.fn(async () => undefined);
  const startNew = vi.fn(async () => undefined);
  const review: PromptReview = {
    busy: false,
    attempts: [],
    missing: [],
    hold: 'missing',
    resume,
    startNew,
    replace: async () => undefined,
    discard: async () => undefined,
    decide: async () => undefined,
  };
  try {
    flushSync(() => root.render(<DeliveryNotice review={review} />));
    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent === text);
    expect(container.textContent).toContain('Conversation unavailable');
    flushSync(() => button('Retry restore')?.click());
    expect(resume).toHaveBeenCalledOnce();
    flushSync(() => button('Start new conversation')?.click());
    expect(startNew).not.toHaveBeenCalled();
    const confirm = document.querySelector('[role="alertdialog"]');
    expect(confirm?.textContent).toContain('without the previous conversation');
    flushSync(() =>
      [...confirm!.querySelectorAll('button')]
        .find((b) => b.textContent === 'Start new conversation')
        ?.click()
    );
    expect(startNew).toHaveBeenCalledOnce();
  } finally {
    root.unmount();
    container.remove();
  }
});
