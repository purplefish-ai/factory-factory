import { createElement } from 'react';
import { actFlushSync, waitForReact } from '@/test-utils/react-act';
import type { AgentCreationKind } from './types';

const labels: Record<AgentCreationKind, string> = {
  scheduled: 'Scheduled automation',
  event: 'Event-triggered automation',
  'slack-reaction': 'Slack reaction',
};

export function applyAgentPhoneLayout(): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = '[data-agents-layout] { flex-direction: column; }';
  document.head.append(style);
  return style;
}

export function confirmButton(): HTMLButtonElement {
  const dialog = document.querySelector('[role="alertdialog"]');
  if (!dialog) {
    throw new Error('Missing delete confirmation dialog');
  }
  return button('Delete', dialog);
}

export function button(text: string, scope: ParentNode = document): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === text
  );
  if (!found) {
    throw new Error(`Missing button: ${text}`);
  }
  return found;
}

export async function chooseFirstAutomation(
  scope: ParentNode,
  kind: AgentCreationKind = 'scheduled'
) {
  await waitForReact(() => {
    const button = scope.querySelector<HTMLButtonElement>(
      `main button[aria-label="${labels[kind]}"]`
    );
    if (!button) {
      throw new Error(`Missing ${kind} automation choice`);
    }
    actFlushSync(() => button.click());
  });
}

export async function chooseAgentCreation(
  scope: ParentNode,
  kind: AgentCreationKind = 'scheduled'
) {
  const trigger = [...scope.querySelectorAll('button')].find(
    (button) => button.textContent === 'Create automation'
  );
  if (!trigger) {
    throw new Error('Missing Create automation menu');
  }
  actFlushSync(() =>
    trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }))
  );
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (element) => element.getAttribute('aria-label') === labels[kind]
  );
  if (!item) {
    throw new Error(`Missing ${kind} creation choice`);
  }
  actFlushSync(() => item.click());
  await waitForReact(() => {
    if (document.querySelector('[role="menu"]')) {
      throw new Error('Creation menu is still closing');
    }
  });
}

export function renderEventCreationCancel(onCancel: () => void) {
  return createElement('button', { type: 'button', onClick: onCancel }, 'Cancel');
}

export function fillAgentDraft(scope: ParentNode, name: string, instructions: string) {
  actFlushSync(() => {
    for (const [selector, value, prototype] of [
      ['input[name="name"]', name, HTMLInputElement.prototype],
      ['textarea', instructions, HTMLTextAreaElement.prototype],
    ] as const) {
      const field = scope.querySelector(selector);
      if (!field) {
        throw new Error(`Missing draft field: ${selector}`);
      }
      Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
}
