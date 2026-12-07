import { describe, expect, it, vi } from 'vitest';
import { ApplicationError } from '@/backend/lib/application-error';
import { resolveSessionModelForProvider } from '@/backend/lib/session-model';
import {
  type CreatedWorkspace,
  launchWorkspace,
  type WorkspaceLaunchPorts,
  type WorkspaceLaunchSource,
} from '@/backend/orchestration/workspace-lifecycle/workspace-launch.orchestrator';
import { deferred } from '@/test-utils/deferred';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';

const sources = [
  {
    source: {
      type: 'MANUAL',
      projectId: 'p1',
      name: 'Manual',
      branchName: 'feature/manual',
      provider: 'CODEX',
    },
    provider: 'CODEX',
    branchName: 'feature/manual',
    useExistingBranch: false,
  },
  {
    source: { type: 'RESUME_BRANCH', projectId: 'p1', branchName: 'feature/resume' },
    provider: undefined,
    branchName: 'feature/resume',
    useExistingBranch: true,
  },
  {
    source: {
      type: 'GITHUB_ISSUE',
      projectId: 'p1',
      issueNumber: 42,
      issueUrl: 'https://github.com/org/repo/issues/42',
      provider: 'CODEX',
    },
    provider: 'CODEX',
    branchName: undefined,
    useExistingBranch: false,
  },
  {
    source: {
      type: 'LINEAR_ISSUE',
      projectId: 'p1',
      issueId: 'linear-42',
      issueIdentifier: 'ENG-42',
      issueUrl: 'https://linear.app/org/issue/ENG-42',
      provider: 'CODEX',
    },
    provider: 'CODEX',
    branchName: undefined,
    useExistingBranch: false,
  },
] as const satisfies readonly {
  source: WorkspaceLaunchSource;
  provider: 'CODEX' | undefined;
  branchName: string | undefined;
  useExistingBranch: boolean;
}[];

function createPorts() {
  const workspace = unsafeCoerce<CreatedWorkspace>({ id: 'w-created', name: 'Persisted name' });
  const events: string[] = [];
  const ports = {
    getMaxSessionsPerWorkspace: vi.fn(() => 2),
    resolveProvider: vi.fn((_provider?: 'CLAUDE' | 'CODEX', model?: string) => {
      events.push('provider');
      resolveSessionModelForProvider(model, 'CODEX');
      return Promise.resolve('CODEX' as const);
    }),
    getLaunchOptions: vi.fn(() =>
      Promise.resolve({
        provider: 'CODEX' as const,
        model: 'model',
        reasoning: { options: [] },
        planMode: { supported: true, selected: false },
        accessMode: {
          options: [
            { value: 'read-only', label: 'Read only' },
            { value: 'agent', label: 'Auto review' },
          ],
        },
      })
    ),
    checkCliHealth: vi.fn(() => {
      events.push('health');
      return Promise.resolve({
        claude: { isInstalled: true },
        codex: { isInstalled: true, isAuthenticated: true },
      });
    }),
    createWorkspace: vi.fn(() => {
      events.push('workspace');
      return Promise.resolve(workspace);
    }),
    createDefaultSession: vi.fn(() => {
      events.push('session');
      return Promise.resolve({ id: 'session-1' });
    }),
    initializeWorktree: vi.fn(() => {
      events.push('initialize');
      return Promise.resolve();
    }),
    logger: { warn: vi.fn(), error: vi.fn() },
  } satisfies WorkspaceLaunchPorts;
  return { ports, workspace, events };
}

describe.each(sources)(
  '$source.type launch',
  ({ source, provider, branchName, useExistingBranch }) => {
    it('preflights, persists, provisions, then starts background initialization', async () => {
      const { ports, workspace, events } = createPorts();
      await expect(launchWorkspace(source, ports)).resolves.toEqual({
        workspace,
        defaultSessionId: 'session-1',
      });
      expect(events).toEqual(['provider', 'health', 'workspace', 'session', 'initialize']);
      expect(ports.resolveProvider).toHaveBeenCalledWith(provider);
      expect(ports.createWorkspace).toHaveBeenCalledWith(source);
      expect(ports.createDefaultSession).toHaveBeenCalledWith({
        workspaceId: 'w-created',
        workflow: 'followup',
        name: 'Chat 1',
        provider: 'CODEX',
        providerProjectPath: null,
      });
      expect(ports.initializeWorktree).toHaveBeenCalledWith('w-created', {
        branchName,
        useExistingBranch,
        priority: 'interactive',
      });
    });

    it('uses capacity only as the provisioning enable gate', async () => {
      const { ports, workspace, events } = createPorts();
      ports.getMaxSessionsPerWorkspace.mockReturnValue(0);
      await expect(launchWorkspace(source, ports)).resolves.toEqual({
        workspace,
        defaultSessionId: null,
      });
      expect(events).toEqual(['workspace', 'initialize']);
    });

    it('rejects an unavailable effective provider before persistence', async () => {
      const { ports, events } = createPorts();
      ports.checkCliHealth.mockResolvedValue({
        claude: { isInstalled: true },
        codex: { isInstalled: false, isAuthenticated: false },
      });
      await expect(launchWorkspace(source, ports)).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message:
          'Cannot create workspace: Codex provider is unavailable: Codex CLI is not installed.',
      });
      expect(events).toEqual(['provider']);
      expect(ports.createWorkspace).not.toHaveBeenCalled();
      expect(ports.createDefaultSession).not.toHaveBeenCalled();
      expect(ports.initializeWorktree).not.toHaveBeenCalled();
    });

    it('propagates failed preflight without persistence', async () => {
      const { ports, events } = createPorts();
      const failure = new Error('Health check failed');
      ports.checkCliHealth.mockRejectedValue(failure);
      await expect(launchWorkspace(source, ports)).rejects.toBe(failure);
      expect(events).toEqual(['provider']);
    });

    it('propagates persistence failure without session provisioning or initialization', async () => {
      const { ports, events } = createPorts();
      const failure = new ApplicationError('NOT_FOUND', 'Project missing');
      ports.createWorkspace.mockRejectedValue(failure);
      await expect(launchWorkspace(source, ports)).rejects.toBe(failure);
      expect(events).toEqual(['provider', 'health']);
    });

    it('retains the workspace and initializes after failed session provisioning', async () => {
      const { ports, workspace } = createPorts();
      ports.createDefaultSession.mockRejectedValue('Session insert failed');
      await expect(launchWorkspace(source, ports)).resolves.toEqual({
        workspace,
        defaultSessionId: null,
      });
      expect(ports.logger.warn).toHaveBeenCalledWith(
        'Failed to create default session for workspace',
        { workspaceId: 'w-created', error: 'Session insert failed' }
      );
      expect(ports.initializeWorktree).toHaveBeenCalledWith('w-created', {
        branchName,
        useExistingBranch,
        priority: 'interactive',
      });
    });

    it.each([new Error('Worktree failed'), 'Worktree failed'])(
      'returns before initialization settles and logs background failure %s',
      async (failure) => {
        const { ports, workspace } = createPorts();
        let rejectInit!: (reason: unknown) => void;
        ports.initializeWorktree.mockReturnValue(
          new Promise((_, reject) => {
            rejectInit = reject;
          })
        );
        await expect(launchWorkspace(source, ports)).resolves.toEqual({
          workspace,
          defaultSessionId: 'session-1',
        });
        const errorLogged = deferred();
        ports.logger.error.mockImplementationOnce(() => errorLogged.resolve());
        rejectInit(failure);
        await errorLogged.promise;
        expect(ports.logger.error).toHaveBeenCalledWith(
          'Unexpected error during background workspace initialization',
          expect.objectContaining({ message: 'Worktree failed' }),
          { workspaceId: 'w-created' }
        );
      }
    );
  }
);

it.each([0, 2])(
  'rejects an explicit cross-provider model before persistence at capacity %s',
  async (capacity) => {
    const { ports } = createPorts();
    ports.getMaxSessionsPerWorkspace.mockReturnValue(capacity);
    await expect(
      launchWorkspace(
        {
          type: 'MANUAL',
          projectId: 'p1',
          name: 'Wrong model',
          provider: 'CODEX',
          model: 'sonnet',
        },
        ports
      )
    ).rejects.toThrow('not compatible');
    expect(ports.createWorkspace).not.toHaveBeenCalled();
    expect(ports.createDefaultSession).not.toHaveBeenCalled();
  }
);

describe('manual launch settings forwarding', () => {
  it.each([
    {
      reasoningEffort: 'max',
      planModeEnabled: true,
      accessMode: 'read-only',
      codexAccountId: 'account-b',
    },
    { reasoningEffort: null, planModeEnabled: false },
    {},
  ])('preserves exact supplied intent and omits absent fields: %j', async (settings) => {
    const { ports } = createPorts();
    await launchWorkspace(
      { type: 'MANUAL', projectId: 'p1', name: 'Launch choices', provider: 'CODEX', ...settings },
      ports
    );
    expect(ports.createDefaultSession).toHaveBeenCalledExactlyOnceWith({
      workspaceId: 'w-created',
      workflow: 'followup',
      name: 'Chat 1',
      provider: 'CODEX',
      providerProjectPath: null,
      ...settings,
    });
  });

  it('retains the workspace without substituting another session after provisioning fails', async () => {
    const { ports, workspace } = createPorts();
    ports.createDefaultSession.mockRejectedValue(new Error('Session insert failed'));
    await expect(
      launchWorkspace(
        {
          type: 'MANUAL',
          projectId: 'p1',
          name: 'Launch choices',
          provider: 'CODEX',
          reasoningEffort: 'max',
          planModeEnabled: true,
        },
        ports
      )
    ).resolves.toEqual({ workspace, defaultSessionId: null });
    expect(ports.createDefaultSession).toHaveBeenCalledTimes(1);
    expect(ports.initializeWorktree).toHaveBeenCalledTimes(1);
  });
});

const childSource = {
  type: 'CHILD_WORKSPACE',
  projectId: 'p1',
  parentWorkspaceId: 'parent-1',
  name: 'Child',
  initialPrompt: 'Implement the child task',
  reportBackOn: 'Finished implementation',
} as const;
const periodicSource = {
  type: 'PERIODIC_TASK',
  projectId: 'p1',
  periodicTaskId: 'task-1',
  name: 'Daily task',
  initialPrompt: 'Run scheduled work',
  ratchetEnabled: true,
} as const;

describe('child workspace launch policy', () => {
  it('persists before resolving the provider and provisions even at zero capacity without preflight', async () => {
    const { ports, events, workspace } = createPorts();
    ports.getMaxSessionsPerWorkspace.mockReturnValue(0);
    await expect(launchWorkspace(childSource, ports)).resolves.toEqual({
      workspace,
      defaultSessionId: 'session-1',
    });
    expect(events).toEqual(['workspace', 'provider', 'session', 'initialize']);
    expect(ports.getMaxSessionsPerWorkspace).not.toHaveBeenCalled();
    expect(ports.checkCliHealth).not.toHaveBeenCalled();
    expect(ports.resolveProvider).toHaveBeenCalledWith();
    expect(ports.createWorkspace).toHaveBeenCalledWith(childSource);
    expect(ports.createDefaultSession).toHaveBeenCalledWith({
      workspaceId: 'w-created',
      workflow: 'followup',
      name: 'Chat 1',
      provider: 'CODEX',
      providerProjectPath: null,
    });
    expect(ports.initializeWorktree).toHaveBeenCalledExactlyOnceWith('w-created');
  });

  it.each(['provider', 'session'])(
    'retains and initializes the child after %s failure',
    async (stage) => {
      const { ports, workspace } = createPorts();
      const failure = new Error('provision failed');
      if (stage === 'provider') {
        ports.resolveProvider.mockRejectedValue(failure);
      } else {
        ports.createDefaultSession.mockRejectedValue(failure);
      }
      await expect(launchWorkspace(childSource, ports)).resolves.toEqual({
        workspace,
        defaultSessionId: null,
      });
      expect(ports.logger.warn).toHaveBeenCalledWith(
        'Failed to create default session for child workspace',
        { workspaceId: 'w-created', error: 'provision failed' }
      );
      expect(ports.initializeWorktree).toHaveBeenCalledExactlyOnceWith('w-created');
      if (stage === 'provider') {
        expect(ports.createDefaultSession).not.toHaveBeenCalled();
      }
    }
  );

  it('propagates creation failure before provisioning or initialization', async () => {
    const { ports } = createPorts();
    const failure = new ApplicationError('INVALID_INPUT', 'Invalid parent');
    ports.createWorkspace.mockRejectedValue(failure);
    await expect(launchWorkspace(childSource, ports)).rejects.toBe(failure);
    expect(ports.resolveProvider).not.toHaveBeenCalled();
    expect(ports.createDefaultSession).not.toHaveBeenCalled();
    expect(ports.initializeWorktree).not.toHaveBeenCalled();
  });
});

describe('periodic task launch policy', () => {
  it('requires its unattended workflow session without provider resolution, health or capacity checks', async () => {
    const { ports, events, workspace } = createPorts();
    ports.getMaxSessionsPerWorkspace.mockReturnValue(0);
    await expect(launchWorkspace(periodicSource, ports)).resolves.toEqual({
      workspace,
      defaultSessionId: 'session-1',
    });
    expect(events).toEqual(['workspace', 'session', 'initialize']);
    expect(ports.getMaxSessionsPerWorkspace).not.toHaveBeenCalled();
    expect(ports.resolveProvider).not.toHaveBeenCalled();
    expect(ports.checkCliHealth).not.toHaveBeenCalled();
    expect(ports.createWorkspace).toHaveBeenCalledWith(periodicSource);
    expect(ports.createDefaultSession).toHaveBeenCalledWith({
      workspaceId: 'w-created',
      workflow: 'periodic-task',
      name: 'Agent',
    });
    expect(ports.initializeWorktree).toHaveBeenCalledExactlyOnceWith('w-created');
  });

  it('propagates required-session failure after persistence without scheduling initialization', async () => {
    const { ports, events } = createPorts();
    const failure = new Error('session insert failed');
    ports.createDefaultSession.mockRejectedValue(failure);
    await expect(launchWorkspace(periodicSource, ports)).rejects.toBe(failure);
    expect(events).toEqual(['workspace']);
    expect(ports.createWorkspace).toHaveBeenCalledOnce();
    expect(ports.initializeWorktree).not.toHaveBeenCalled();
    expect(ports.logger.warn).not.toHaveBeenCalled();
  });
});

describe.each([childSource, periodicSource])('$type background initialization', (source) => {
  it('returns before initialization settles and reports failure with the source-specific log', async () => {
    const { ports, workspace } = createPorts();
    let rejectInit!: (reason: unknown) => void;
    ports.initializeWorktree.mockReturnValue(
      new Promise((_, reject) => {
        rejectInit = reject;
      })
    );
    await expect(launchWorkspace(source, ports)).resolves.toEqual({
      workspace,
      defaultSessionId: 'session-1',
    });
    const failure = new Error('init failed');
    const errorLogged = deferred();
    ports.logger.error.mockImplementationOnce(() => errorLogged.resolve());
    rejectInit(failure);
    await errorLogged.promise;
    expect(ports.logger.error).toHaveBeenCalledWith(
      ...(source.type === 'CHILD_WORKSPACE'
        ? ['Child workspace init failed', { workspaceId: 'w-created', error: failure }]
        : [
            'Failed to initialize workspace for periodic task',
            failure,
            { workspaceId: 'w-created' },
          ])
    );
    expect(ports.initializeWorktree).toHaveBeenCalledExactlyOnceWith('w-created');
  });
});

it.each(['plan', 'bypassPermissions', 'missing'])(
  'rejects explicit access %s before workspace persistence',
  async (accessMode) => {
    const { ports } = createPorts();
    await expect(
      launchWorkspace(
        {
          type: 'MANUAL',
          projectId: 'p1',
          name: 'Invalid access',
          provider: 'CODEX',
          model: 'gpt-6-sol',
          accessMode,
        },
        ports
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(ports.createWorkspace).not.toHaveBeenCalled();
    expect(ports.createDefaultSession).not.toHaveBeenCalled();
    expect(ports.initializeWorktree).not.toHaveBeenCalled();
  }
);

it.each([undefined, 'account-b'])(
  'validates supported access against the resolved provider/model and account %s before provisioning',
  async (codexAccountId) => {
    const { ports } = createPorts();
    await launchWorkspace(
      {
        type: 'MANUAL',
        projectId: 'p1',
        name: 'Access',
        provider: 'CODEX',
        model: 'gpt-6-sol',
        accessMode: 'agent',
        ...(codexAccountId ? { codexAccountId } : {}),
      },
      ports
    );
    expect(ports.getLaunchOptions).toHaveBeenCalledWith({
      provider: 'CODEX',
      model: 'gpt-6-sol',
      ...(codexAccountId ? { codexAccountId } : {}),
    });
    expect(ports.createDefaultSession).toHaveBeenCalledWith(
      expect.objectContaining({ accessMode: 'agent' })
    );
  }
);

it('validates access even when capacity disables default session creation', async () => {
  const { ports } = createPorts();
  ports.getMaxSessionsPerWorkspace.mockReturnValue(0);
  await expect(
    launchWorkspace(
      { type: 'MANUAL', projectId: 'p1', name: 'Access', accessMode: 'missing' },
      ports
    )
  ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  expect(ports.createWorkspace).not.toHaveBeenCalled();
});

it('does not persist a workspace when access discovery fails', async () => {
  const { ports } = createPorts();
  ports.getLaunchOptions.mockRejectedValueOnce(new Error('Discovery unavailable'));
  await expect(
    launchWorkspace(
      { type: 'MANUAL', projectId: 'p1', name: 'Access', provider: 'CODEX', accessMode: 'agent' },
      ports
    )
  ).rejects.toThrow('Discovery unavailable');
  expect(ports.createWorkspace).not.toHaveBeenCalled();
});

it('validates the chosen account before workspace persistence', async () => {
  const { ports } = createPorts();
  const validateCodexAccount = vi
    .fn<() => Promise<void>>()
    .mockRejectedValue(
      new ApplicationError('PRECONDITION_FAILED', 'Selected account is unavailable')
    );
  await expect(
    launchWorkspace(
      {
        type: 'MANUAL',
        projectId: 'p1',
        name: 'Account',
        provider: 'CODEX',
        codexAccountId: 'account-b',
      },
      { ...ports, validateCodexAccount }
    )
  ).rejects.toThrow('Selected account');
  expect(validateCodexAccount).toHaveBeenCalledWith({ accountId: 'account-b', model: undefined });
  expect(ports.createWorkspace).not.toHaveBeenCalled();
});
it('allows a usable managed account when the global Codex login is absent', async () => {
  const { ports } = createPorts();
  ports.checkCliHealth.mockResolvedValue({
    claude: { isInstalled: true },
    codex: { isInstalled: true, isAuthenticated: false },
  });
  const validateCodexAccount = vi.fn(async () => undefined);
  await expect(
    launchWorkspace(
      {
        type: 'MANUAL',
        projectId: 'p1',
        name: 'Managed',
        provider: 'CODEX',
        codexAccountId: 'account-b',
      },
      { ...ports, validateCodexAccount }
    )
  ).resolves.toMatchObject({ defaultSessionId: 'session-1' });
  expect(ports.createDefaultSession).toHaveBeenCalledWith(
    expect.objectContaining({ codexAccountId: 'account-b' })
  );
});

it.each(['CLAUDE', undefined] as const)(
  'rejects a Codex account with effective Claude provider before persistence (explicit=%s)',
  async (provider) => {
    const { ports } = createPorts();
    ports.resolveProvider.mockResolvedValue(unsafeCoerce('CLAUDE'));
    await expect(
      launchWorkspace(
        { type: 'MANUAL', projectId: 'p1', name: 'Invalid', provider, codexAccountId: 'managed' },
        ports
      )
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(ports.createWorkspace).not.toHaveBeenCalled();
    expect(ports.createDefaultSession).not.toHaveBeenCalled();
  }
);

it('validates an explicit account/model even when workspace session provisioning is disabled', async () => {
  const { ports } = createPorts();
  ports.getMaxSessionsPerWorkspace.mockReturnValue(0);
  const validateCodexAccount = vi
    .fn()
    .mockRejectedValue(new ApplicationError('PRECONDITION_FAILED', 'Unsupported account model'));
  await expect(
    launchWorkspace(
      {
        type: 'MANUAL',
        projectId: 'p1',
        name: 'Invalid',
        provider: 'CODEX',
        model: 'gpt-unsupported',
        codexAccountId: 'managed',
      },
      { ...ports, validateCodexAccount }
    )
  ).rejects.toThrow('Unsupported account model');
  expect(validateCodexAccount).toHaveBeenCalledWith({
    accountId: 'managed',
    model: 'gpt-unsupported',
  });
  expect(ports.createWorkspace).not.toHaveBeenCalled();
});

it('maps unavailable account admission to a recoverable precondition before persistence', async () => {
  const { ports } = createPorts();
  ports.checkCliHealth.mockResolvedValue({
    claude: { isInstalled: true },
    codex: { isInstalled: true, isAuthenticated: false },
  });
  const validateCodexAccount = vi.fn().mockRejectedValue(new Error('No signed-in account'));
  await expect(
    launchWorkspace(
      { type: 'MANUAL', projectId: 'p1', name: 'Invalid', provider: 'CODEX' },
      { ...ports, validateCodexAccount }
    )
  ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'No signed-in account' });
  expect(ports.createWorkspace).not.toHaveBeenCalled();
});

it.each(['xhigh', null] as const)(
  'validates explicit reasoning effort before workspace persistence (%s)',
  async (reasoningEffort) => {
    const { ports } = createPorts();
    const validateCodexAccount = vi
      .fn()
      .mockRejectedValue(
        new ApplicationError('PRECONDITION_FAILED', 'Requested effort unavailable')
      );
    await expect(
      launchWorkspace(
        {
          type: 'MANUAL',
          projectId: 'p1',
          name: 'Effort',
          provider: 'CODEX',
          model: 'gpt',
          reasoningEffort,
        },
        { ...ports, validateCodexAccount }
      )
    ).rejects.toThrow('Requested effort unavailable');
    expect(validateCodexAccount).toHaveBeenCalledWith({
      accountId: undefined,
      model: 'gpt',
      reasoningEffort,
    });
    expect(ports.createWorkspace).not.toHaveBeenCalled();
  }
);

it('passes a selected Claude profile through preflight and default session creation', async () => {
  const { ports } = createPorts();
  const validateClaudeAccount = vi.fn().mockResolvedValue(undefined);
  const source = {
    type: 'MANUAL',
    name: 'Claude workspace',
    projectId: 'p1',
    provider: 'CLAUDE',
    claudeAccountId: 'claude-work',
    model: 'sonnet',
    accessMode: 'agent',
  } as const;
  await launchWorkspace(source, {
    ...ports,
    resolveProvider: vi.fn().mockResolvedValue('CLAUDE'),
    validateClaudeAccount,
  });
  expect(validateClaudeAccount).toHaveBeenCalledExactlyOnceWith({
    accountId: 'claude-work',
    model: 'sonnet',
  });
  expect(ports.getLaunchOptions).toHaveBeenCalledExactlyOnceWith({
    provider: 'CLAUDE',
    claudeAccountId: 'claude-work',
    model: 'sonnet',
  });
  expect(ports.createDefaultSession).toHaveBeenCalledWith(
    expect.objectContaining({ provider: 'CLAUDE', claudeAccountId: 'claude-work' })
  );
});
