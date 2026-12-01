import { expect, it, vi } from 'vitest';
import { readReadyBackgroundPromptRuntime } from './session-core-services';

const sessionId = 'session';

function fixture() {
  const runtime = {
    isRunning: vi.fn(() => true),
    configurationReady: undefined as Promise<void> | undefined,
    pendingConfigUpdates: undefined as Promise<void> | undefined,
    isPromptInFlight: false,
  };
  const acpRuntimeManager = {
    getClient: vi.fn<() => typeof runtime | undefined>().mockReturnValue(runtime),
    isStopInProgress: vi.fn(() => false),
  };
  const sessionDomainService = {
    getQueueLength: vi.fn<(_id: string, options: { includeDispatching: true }) => number>(() => 0),
  };
  return {
    runtime,
    acpRuntimeManager,
    sessionDomainService,
    read: () =>
      readReadyBackgroundPromptRuntime(sessionId, { acpRuntimeManager, sessionDomainService }),
  };
}

it('returns the exact ready handle from the supplied application graph', () => {
  const h = fixture();
  expect(h.read()).toBe(h.runtime);
  expect(h.acpRuntimeManager.getClient).toHaveBeenCalledExactlyOnceWith(sessionId);
  expect(h.acpRuntimeManager.isStopInProgress).toHaveBeenCalledExactlyOnceWith(sessionId);
  expect(h.sessionDomainService.getQueueLength).toHaveBeenCalledExactlyOnceWith(sessionId, {
    includeDispatching: true,
  });
});

it.each([
  ['has no client', (h) => h.acpRuntimeManager.getClient.mockReturnValue(undefined)],
  ['has a non-running client', (h) => h.runtime.isRunning.mockReturnValue(false)],
  [
    'is configuring the client',
    (h) => {
      h.runtime.configurationReady = Promise.resolve();
    },
  ],
  [
    'has pending config updates',
    (h) => {
      h.runtime.pendingConfigUpdates = Promise.resolve();
    },
  ],
  [
    'is already sending a prompt',
    (h) => {
      h.runtime.isPromptInFlight = true;
    },
  ],
  ['is stopping', (h) => h.acpRuntimeManager.isStopInProgress.mockReturnValue(true)],
  [
    'has an ordinary queued prompt',
    (h) => h.sessionDomainService.getQueueLength.mockReturnValue(1),
  ],
  [
    'has a local prompt preparing for dispatch',
    (h) => {
      h.sessionDomainService.getQueueLength.mockImplementation((_id, options) =>
        options?.includeDispatching ? 1 : 0
      );
    },
  ],
] satisfies [string, (h: ReturnType<typeof fixture>) => void][])(
  'blocks when the session %s',
  (_reason, block) => {
    const h = fixture();
    block(h);
    expect(h.read()).toBeNull();
  }
);
