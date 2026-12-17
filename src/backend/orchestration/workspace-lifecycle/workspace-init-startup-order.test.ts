import './workspace-init.test-harness';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FactoryConfigService, startupScriptService } from '@/backend/services/run-script';
import {
  sessionDataService,
  sessionDispatchService,
  sessionDomainService,
  sessionLifecycleService,
} from '@/backend/services/session';
import {
  gitOpsService,
  workspaceDataService,
  workspaceStateMachine,
} from '@/backend/services/workspace';
import { SessionStatus } from '@/shared/core';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import {
  clearWorkspaceInitOrchestratorStateForTests,
  initializeWorkspaceWorktree,
} from './workspace-init.orchestrator';
import {
  WORKSPACE_ID,
  makeWorkspaceWithProject,
  setupHappyPath,
} from './workspace-init.test-harness';

async function expectAgentNotStarted() {
  // Drain resolved startup reads while the script/readiness barrier remains held.
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(sessionLifecycleService.startSession).not.toHaveBeenCalled();
}

describe('workspace initialization startup order', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWorkspaceInitOrchestratorStateForTests();
    setupHappyPath();
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
  });

  it.each([false, true])(
    'reserves initial launch before READY and releases on exit (failure: %s)',
    async (failReady) => {
      const release = vi.fn();
      vi.mocked(sessionDomainService.beginInitialLaunch).mockReturnValueOnce(release);
      vi.mocked(workspaceStateMachine.markReady).mockImplementationOnce(() => {
        expect(sessionDomainService.beginInitialLaunch).toHaveBeenCalledWith('session-1');
        expect(release).not.toHaveBeenCalled();
        if (failReady) {
          throw new Error('Readiness failed');
        }
        return Promise.resolve(unsafeCoerce({}));
      });
      vi.mocked(sessionLifecycleService.startSession).mockImplementationOnce(() => {
        expect(release).not.toHaveBeenCalled();
        return Promise.resolve();
      });
      vi.mocked(sessionDispatchService.tryDispatchNextMessage).mockImplementation(() => {
        expect(release).not.toHaveBeenCalled();
        return Promise.resolve();
      });
      await initializeWorkspaceWorktree(WORKSPACE_ID);
      expect(release).toHaveBeenCalledOnce();
    }
  );

  it('retains one initial prompt and attachments when failed provisioning is retried', async () => {
    const attachments = [
      {
        id: 'attachment-1',
        name: 'context.txt',
        type: 'text/plain',
        size: 7,
        data: 'context',
        contentType: 'text',
      },
    ];
    setupHappyPath({
      creationMetadata: { initialPrompt: 'Keep this task queued', initialAttachments: attachments },
    });
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
    vi.mocked(sessionDomainService.enqueueInitialMessage)
      .mockReturnValueOnce({ position: 0 })
      .mockReturnValueOnce(null);
    vi.mocked(workspaceStateMachine.markReady).mockRejectedValueOnce(
      new Error('Setup interrupted')
    );

    await initializeWorkspaceWorktree(WORKSPACE_ID);
    expect(sessionLifecycleService.startSession).not.toHaveBeenCalled();
    await initializeWorkspaceWorktree(WORKSPACE_ID);

    expect(sessionDomainService.emitDelta).toHaveBeenCalledTimes(1);
    expect(sessionDomainService.emitDelta).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({
        userMessage: expect.objectContaining({ text: 'Keep this task queued', attachments }),
      })
    );
    expect(sessionLifecycleService.startSession).toHaveBeenCalledTimes(1);
  });

  it('runs setup during prompt preparation and publishes the queue before readiness', async () => {
    setupHappyPath({ githubIssueNumber: 42 });
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
    const workspace = makeWorkspaceWithProject({ githubIssueNumber: 42 });
    const promptWorkspaceRead = Promise.withResolvers<typeof workspace>();
    const setupFinished = Promise.withResolvers<{ success: boolean }>();
    vi.mocked(workspaceDataService.findByIdWithProject)
      .mockResolvedValueOnce(workspace)
      .mockReturnValueOnce(promptWorkspaceRead.promise);
    vi.mocked(sessionDomainService.enqueueInitialMessage).mockReturnValue({ position: 0 });
    vi.mocked(FactoryConfigService.readConfig).mockResolvedValue(
      unsafeCoerce({ scripts: { setup: './setup.sh', run: null, cleanup: null } })
    );
    vi.mocked(startupScriptService.runStartupScript).mockImplementation(
      () => setupFinished.promise as ReturnType<typeof startupScriptService.runStartupScript>
    );
    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(gitOpsService.createWorktree).toHaveBeenCalledOnce();
      expect(startupScriptService.runStartupScript).toHaveBeenCalledOnce();
      setupFinished.resolve({ success: true });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(workspaceStateMachine.markReady).not.toHaveBeenCalled();
      await expectAgentNotStarted();
    } finally {
      promptWorkspaceRead.resolve(workspace);
      setupFinished.resolve({ success: true });
      await initialization;
    }
    expect(sessionDomainService.enqueueInitialMessage).toHaveBeenCalledOnce();
    expect(
      vi.mocked(sessionDomainService.enqueueInitialMessage).mock.invocationCallOrder[0]
    ).toBeLessThan(vi.mocked(workspaceStateMachine.markReady).mock.invocationCallOrder[0]!);
  });

  it('does not publish a late issue prompt after provisioning fails', async () => {
    setupHappyPath({ githubIssueNumber: 42 });
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
    const workspace = makeWorkspaceWithProject({ githubIssueNumber: 42 });
    const promptWorkspaceRead = Promise.withResolvers<typeof workspace>();
    const cleanupFinished =
      Promise.withResolvers<Awaited<ReturnType<typeof workspaceStateMachine.markFailed>>>();
    vi.mocked(workspaceDataService.findByIdWithProject)
      .mockResolvedValueOnce(workspace)
      .mockReturnValueOnce(promptWorkspaceRead.promise);
    vi.mocked(gitOpsService.createWorktree).mockRejectedValue(new Error('Worktree failed'));
    vi.mocked(workspaceStateMachine.markFailed).mockReturnValue(cleanupFinished.promise);
    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(workspaceStateMachine.markFailed).toHaveBeenCalledOnce();
      promptWorkspaceRead.resolve(workspace);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(sessionDomainService.enqueueInitialMessage).not.toHaveBeenCalled();
    } finally {
      promptWorkspaceRead.resolve(workspace);
      cleanupFinished.resolve(unsafeCoerce({}));
      await initialization;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(sessionDomainService.enqueueInitialMessage).not.toHaveBeenCalled();
    expect(sessionLifecycleService.startSession).not.toHaveBeenCalled();
  });

  it('publishes the initial prompt before setup without starting or dispatching the agent', async () => {
    setupHappyPath({ creationMetadata: { initialPrompt: 'Fix the queued startup message' } });
    vi.mocked(sessionDataService.findAgentSessionsByWorkspaceId).mockResolvedValue([
      unsafeCoerce({ id: 'session-1', status: SessionStatus.IDLE, model: 'claude-sonnet' }),
    ]);
    vi.mocked(sessionDomainService.enqueueInitialMessage).mockReturnValue({ position: 0 });
    vi.mocked(FactoryConfigService.readConfig).mockResolvedValue(
      unsafeCoerce({ scripts: { setup: './setup.sh', run: null, cleanup: null } })
    );
    const setupEntered = Promise.withResolvers<void>();
    const setupFinished = Promise.withResolvers<{ success: boolean }>();
    vi.mocked(startupScriptService.runStartupScript).mockImplementation(() => {
      setupEntered.resolve();
      return setupFinished.promise as ReturnType<typeof startupScriptService.runStartupScript>;
    });

    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await setupEntered.promise;
      expect(sessionDomainService.enqueueInitialMessage).toHaveBeenCalledExactlyOnceWith(
        'session-1',
        expect.objectContaining({ text: 'Fix the queued startup message' })
      );
      expect(sessionDomainService.emitDelta).toHaveBeenCalledWith(
        'session-1',
        expect.objectContaining({
          type: 'message_state_changed',
          newState: 'ACCEPTED',
          userMessage: expect.objectContaining({ text: 'Fix the queued startup message' }),
        })
      );
      await expectAgentNotStarted();
      expect(sessionDispatchService.tryDispatchNextMessage).not.toHaveBeenCalled();
    } finally {
      setupFinished.resolve({ success: true });
      await initialization;
    }
    expect(sessionDomainService.enqueueInitialMessage).toHaveBeenCalledTimes(1);
    expect(sessionDomainService.enqueue).not.toHaveBeenCalled();
    expect(sessionLifecycleService.startSession).toHaveBeenCalledTimes(1);
  });

  it('waits for both setup phases and the ready transition before starting the agent', async () => {
    vi.mocked(FactoryConfigService.readConfig).mockResolvedValue(
      unsafeCoerce({ scripts: { setup: './setup.sh', run: null, cleanup: null } })
    );
    vi.mocked(startupScriptService.hasStartupScript).mockReturnValue(true);
    const setupEntered = Promise.withResolvers<void>();
    const setupFinished = Promise.withResolvers<{ success: boolean }>();
    const startupEntered = Promise.withResolvers<void>();
    const startupFinished = Promise.withResolvers<{ success: boolean }>();
    const readyEntered = Promise.withResolvers<void>();
    const readyFinished =
      Promise.withResolvers<Awaited<ReturnType<typeof workspaceStateMachine.markReady>>>();
    vi.mocked(startupScriptService.runStartupScript)
      .mockImplementationOnce(() => {
        setupEntered.resolve();
        return setupFinished.promise as ReturnType<typeof startupScriptService.runStartupScript>;
      })
      .mockImplementationOnce(() => {
        startupEntered.resolve();
        return startupFinished.promise as ReturnType<typeof startupScriptService.runStartupScript>;
      });
    vi.mocked(workspaceStateMachine.markReady).mockImplementation(() => {
      readyEntered.resolve();
      return readyFinished.promise;
    });

    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await setupEntered.promise;
      await expectAgentNotStarted();
      setupFinished.resolve({ success: true });
      await startupEntered.promise;
      await expectAgentNotStarted();
      startupFinished.resolve({ success: true });
      await readyEntered.promise;
      await expectAgentNotStarted();
    } finally {
      setupFinished.resolve({ success: true });
      startupFinished.resolve({ success: true });
      readyFinished.resolve(unsafeCoerce({}));
      await initialization;
    }
    expect(sessionLifecycleService.startSession).toHaveBeenCalledWith('session-1', {
      initialPrompt: '',
      startupModePreset: 'non_interactive',
    });
  });

  it('waits for readiness before starting an agent when no scripts are configured', async () => {
    const readyEntered = Promise.withResolvers<void>();
    const readyFinished =
      Promise.withResolvers<Awaited<ReturnType<typeof workspaceStateMachine.markReady>>>();
    vi.mocked(workspaceStateMachine.markReady).mockImplementation(() => {
      readyEntered.resolve();
      return readyFinished.promise;
    });

    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await readyEntered.promise;
      await expectAgentNotStarted();
    } finally {
      readyFinished.resolve(unsafeCoerce({}));
      await initialization;
    }
    expect(sessionLifecycleService.startSession).toHaveBeenCalledTimes(1);
  });

  it('starts the agent after a setup warning has been persisted', async () => {
    vi.mocked(FactoryConfigService.readConfig).mockResolvedValue(
      unsafeCoerce({ scripts: { setup: './setup.sh', run: null, cleanup: null } })
    );
    vi.mocked(startupScriptService.runStartupScript).mockResolvedValue(
      unsafeCoerce({ success: false, errorMessage: 'setup failed' })
    );
    const warningEntered = Promise.withResolvers<void>();
    const warningFinished =
      Promise.withResolvers<
        Awaited<ReturnType<typeof workspaceStateMachine.markReadyWithWarning>>
      >();
    vi.mocked(workspaceStateMachine.markReadyWithWarning).mockImplementation(() => {
      warningEntered.resolve();
      return warningFinished.promise;
    });

    const initialization = initializeWorkspaceWorktree(WORKSPACE_ID);
    try {
      await warningEntered.promise;
      await expectAgentNotStarted();
    } finally {
      warningFinished.resolve(unsafeCoerce({}));
      await initialization;
    }
    expect(workspaceStateMachine.markReadyWithWarning).toHaveBeenCalledWith(
      WORKSPACE_ID,
      'setup failed'
    );
    expect(sessionLifecycleService.startSession).toHaveBeenCalledTimes(1);
  });
});
