import { describe, expect, it } from 'vitest';
import { describeRuleFixtures, readProjectConfig } from '../testing/rule-fixtures';
import exceptions from './typed-browser-events.exceptions.json' with { type: 'json' };

describeRuleFixtures('typed-browser-events', {
  rejected: [
    'const event = new CustomEvent("voice-mode-changed", { detail: { active: true } });',
    'const event = new window.CustomEvent("ping");',
    'const event = new globalThis.CustomEvent("ping");',
    'export function send(event: Event) { self.dispatchEvent(event); }',
    'export function send(event: Event) { window.dispatchEvent(event); }',
    'export function send(event: Event) { globalThis.dispatchEvent(event); }',
    'export function send(event: Event) { document.dispatchEvent(event); }',
    'export function send(event: Event) { dispatchEvent(event); }',
    'window.addEventListener("workspace-attention-required", () => undefined);',
    'window.removeEventListener("factoryfactory:subagents-changed", listener);',
    'element.addEventListener(`my-event`, listener);',
    'addEventListener("voice-mode-changed", listener);',
    {
      file: 'src/client/features/voice/voice-events.ts',
      source: 'const event = new CustomEvent("voice-mode-changed");',
    },
    {
      // Channel modules use defineBrowserEvent rather than raw events.
      file: 'src/client/lib/voice-mode-events.ts',
      source: 'const event = new CustomEvent("voice-mode-changed");',
    },
  ],
  accepted: [
    'window.addEventListener("resize", listener);',
    'window.addEventListener("pointermove", listener, { signal });',
    'window.removeEventListener("storage", listener);',
    'element.dispatchEvent(new Event("input", { bubbles: true }));',
    'const unsubscribe = voiceModeEvents.subscribe(listener); voiceModeEvents.dispatch({ active: true });',
    'window.addEventListener(eventName, listener);',
    {
      file: 'src/client/lib/browser-events.ts',
      source:
        'export function send() { globalThis.dispatchEvent(new CustomEvent("voice-mode-changed")); globalThis.addEventListener("voice-mode-changed", listener); }',
    },
  ],
});

describe('typed browser event scope', () => {
  it('covers application code and exempts only tests, test helpers, stories and Vite events', () => {
    const overrides = readProjectConfig().overrides;
    const scopes = overrides
      .filter((override) => override.rules['factory/typed-browser-events'] !== undefined)
      .map((override) => [override.files, override.rules['factory/typed-browser-events']]);
    expect(scopes).toEqual([
      [
        [
          'src/client/**/*.{ts,tsx}',
          'src/components/**/*.{ts,tsx}',
          'src/hooks/**/*.{ts,tsx}',
          'src/lib/**/*.{ts,tsx}',
        ],
        'error',
      ],
      [['**/*.test.ts', '**/*.test.tsx'], 'off'],
      [
        [
          'src/**/*.{test-helpers,test-support,test-harness}.{ts,tsx}',
          'src/**/{testing,test-utils}/**',
        ],
        'off',
      ],
      [['**/*.stories.tsx'], 'off'],
    ]);
    expect(Object.keys(exceptions)).toEqual(['src/client/lib/chunk-load-recovery.ts']);
  });
});
