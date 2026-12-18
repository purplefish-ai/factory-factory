import { expect, it, vi } from 'vitest';
import { SessionPromptNotSentError } from '@/backend/services/session/service/errors/session-prompt-not-sent-error';
import { activePromptAttempts } from '@/backend/services/session/service/store/human-attempt-activity';
import { humanDispatchGuard } from './human-attempt';

const conflict = vi.hoisted(() => new Error('External delivery claim changed before dispatch'));
vi.mock('@/backend/services/session/resources/human-prompt.accessor', () => ({
  promptTransaction: (operation: () => unknown) => operation(),
  arm: async () => {
    throw conflict;
  },
}));

it('classifies rolled-back send preparation as unsent and frees the active claim', async () => {
  const settings = {
    selectedModel: null,
    reasoningEffort: null,
    thinkingEnabled: false,
    planModeEnabled: false,
  };
  const guard = humanDispatchGuard({
    sessionId: 's',
    isCurrent: () => true,
    settings,
    messages: [
      {
        id: 'human',
        text: 'test',
        timestamp: new Date().toISOString(),
        settings,
        durable: { revision: 0, generation: 'g', groupId: null },
      },
    ],
  });
  const observation = guard.observePrompt!([], 1).createObservation(
    {
      version: 1,
      runtimeIncarnationId: 'runtime',
      lifecycleGeneration: 1,
      provider: 'CODEX',
      providerSessionId: 'session',
    },
    () => undefined
  );
  const pending = observation.beforeSend();
  await expect(pending).rejects.toBeInstanceOf(SessionPromptNotSentError);
  await expect(pending).rejects.toMatchObject({ cause: conflict });
  expect(activePromptAttempts.size).toBe(0);
});
