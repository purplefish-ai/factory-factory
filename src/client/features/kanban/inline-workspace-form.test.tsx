import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { collectAttachments } from '@/client/features/composer';
import { actFlushSync } from '@/test-utils/react-act';
// @vitest-environment jsdom
import {
  collectAttachmentsMock,
  createFormElement,
  getTestProjectId,
  mocks,
  renderForm,
  textareaLabel,
} from './inline-workspace-form.test-harness';
import { useInlineWorkspaceDraft } from './use-inline-workspace-draft';
import {
  getWorkspaceCreationDraftSnapshot,
  createWorkspaceCreationDraft,
  saveWorkspaceCreationDraft,
  loadWorkspaceCreationDraft,
} from './workspace-creation-draft-storage';

describe('InlineWorkspaceForm', () => {
  it('offers ordinary launch and periodic tasks without auto-iteration controls', () => {
    const { container, root } = renderForm();
    try {
      expect(container.textContent).toContain('Launch');
      expect(container.textContent).toContain('Create automation');
      expect(container.textContent).not.toMatch(/auto.iterat/i);
      expect(container.querySelector('#test-command')).toBeNull();
      expect(container.querySelector('#target-description')).toBeNull();
    } finally {
      actFlushSync(() => root.unmount());
    }
  });

  it('keeps model and thinking in the toolbar and groups secondary workspace settings', () => {
    const { container, root } = renderForm();

    expect(container.querySelector('[aria-label="Toggle ratchet"]')).toBeNull();
    expect(container.textContent).toContain('CLAUDE');
    expect(
      container.querySelector('[aria-label^="New conversation provider and model"]')
    ).not.toBeNull();
    expect(container.querySelector('[aria-label^="Thinking level:"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Plan');
    expect(container.querySelectorAll('[aria-label="Attach files"]')).toHaveLength(2);
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Workspace settings"]')?.click()
    );
    expect(document.body.querySelector('[aria-label="Toggle ratchet"]')).not.toBeNull();
    expect(document.body.textContent).toContain('Plan mode');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('hides ignored workspace-only toolbar controls in periodic task mode', () => {
    const { container, root } = renderForm();
    const periodicTaskItem = Array.from(container.querySelectorAll('div')).find(
      (element) => element.textContent === 'Create automation'
    );

    if (!periodicTaskItem) {
      throw new Error('Expected periodic task menu item to render');
    }

    actFlushSync(() => {
      periodicTaskItem.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(container.querySelector('[aria-label="Toggle ratchet"]')).toBeNull();
    expect(container.textContent).not.toContain('CLAUDE');
    expect(container.textContent).not.toContain('Codex');
    expect(container.textContent).not.toContain('Default');
    expect(container.textContent).not.toContain('Plan');
    expect(container.querySelectorAll('[aria-label="Attach files"]')).toHaveLength(0);
    expect(container.textContent?.match(/Schedule/g)).toHaveLength(1);
    expect(textareaLabel(container)).toBe('Instructions');
    expect(container.textContent).toContain('Daily');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('composes launch and ratchet edits and ignores stale controls after discard', async () => {
    const root = createRoot(document.createElement('div'));
    let current!: ReturnType<typeof useInlineWorkspaceDraft>;
    function Harness() {
      current = useInlineWorkspaceDraft(getTestProjectId(), false);
      return null;
    }
    try {
      await act(() => root.render(<Harness />));
      const controls = current.launchSelection.controlsProps;
      await act(() => {
        current.setRatchetEnabled(true);
        controls.onModelChange?.('chosen-model');
        controls.reasoning?.onChange('high');
      });
      expect(current.draft.ratchetEnabled).toBe(true);
      expect(current.draft.launchSelection?.drafts.CLAUDE).toMatchObject({
        model: 'chosen-model',
        reasoningEffort: 'high',
      });
      mocks.userSettings.defaultClaudeModel = 'new-default';
      await act(async () => {
        // This harness has no IndexedDB. The in-memory discard still succeeds.
        await current.discardDraft().catch(() => undefined);
      });
      await act(() => controls.onModelChange?.('stale-model'));
      expect(current.hasDraft).toBe(false);
      expect(current.launchSelection.creationDefaults.model).toBe('new-default');
    } finally {
      await act(() => root.unmount());
    }
  });

  it('updates the draft while leaving textarea sizing to the browser', () => {
    const { container, root, textarea } = renderForm();
    const setTextareaValue = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value'
    )?.set;

    if (!setTextareaValue) {
      throw new Error('Expected textarea value setter');
    }

    actFlushSync(() => {
      setTextareaValue.call(textarea, 'Investigate clipping');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    expect(mocks.detectFileMentionMock).toHaveBeenCalledWith('Investigate clipping');
    const { draft } = getWorkspaceCreationDraftSnapshot(getTestProjectId());
    expect(draft?.prompt).toBe('Investigate clipping');
    expect(draft?.launchSelection?.defaults).toEqual({
      defaultSessionProvider: 'CLAUDE',
      defaultClaudeModel: 'saved-sonnet',
      defaultCodexModel: 'saved-sol',
    });
    expect(textarea.style.height).toBe('');

    actFlushSync(() => root.unmount());
    container.remove();
  });

  it('preserves internal scrolling when sizing a prompt without native content sizing', () => {
    vi.stubGlobal('CSS', { supports: () => false });
    const { textarea } = renderForm();
    textarea.scrollTop = 180;
    Object.defineProperty(textarea, 'scrollHeight', {
      get: () => {
        // Measuring at auto height expands the field and clamps its internal scroll.
        textarea.scrollTop = 0;
        return 600;
      },
    });
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    actFlushSync(() => {
      setValue?.call(textarea, 'Long prompt\n'.repeat(30));
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(textarea.style.height).toBe('240px');
    expect(textarea.scrollTop).toBe(180);
  });
});

it('sends the saved provider model when launching a workspace', () => {
  const { container, root } = renderForm();
  try {
    const launch = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Launch'
    );
    expect(launch).toBeDefined();
    actFlushSync(() => launch?.click());
    expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'CLAUDE', model: 'saved-sonnet' })
    );
  } finally {
    actFlushSync(() => root.unmount());
  }
});

it('retains the chosen provider and model when saved settings refetch during a workspace draft', () => {
  const { container, root } = renderForm();
  try {
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Choose Codex"]')?.click()
    );
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Choose model"]')?.click()
    );
    mocks.userSettings = {
      ...mocks.userSettings,
      defaultSessionProvider: 'CLAUDE',
      defaultCodexModel: 'changed-default',
    };
    actFlushSync(() =>
      root.render(
        createFormElement({
          projectId: getTestProjectId(),
          existingNames: [],
          onCancel: vi.fn(),
          onCreated: vi.fn(),
        })
      )
    );
    const launch = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Launch'
    );
    actFlushSync(() => launch?.click());
    expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'CODEX', model: 'chosen-model' })
    );
  } finally {
    actFlushSync(() => root.unmount());
  }
});

it.each(['loading', 'failed'])(
  'allows periodic task creation while chat defaults are %s',
  async (status) => {
    await act(() => {
      mocks.settingsUnavailable = true;
      mocks.settingsLoading = status === 'loading';
      mocks.settingsError = status === 'failed' ? new Error('Defaults failed') : null;
      const { container, root, textarea } = renderForm();
      try {
        const modeButton = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.className.includes('rounded-l-none')
        );
        expect(modeButton?.disabled).toBe(false);
        expect(
          [...container.querySelectorAll<HTMLButtonElement>('button')].find(
            (button) => button.textContent === 'Launch'
          )?.disabled
        ).toBe(true);
        const periodicMode = [...container.querySelectorAll('div')].find(
          (element) => element.textContent === 'Create automation'
        );
        actFlushSync(() => periodicMode?.click());
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        actFlushSync(() => {
          setter?.call(textarea, 'Run the periodic review');
          textarea.dispatchEvent(new Event('input', { bubbles: true }));
        });
        const create = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
          (button) => button.textContent === 'Create and run'
        );
        expect(create?.disabled).toBe(false);
        actFlushSync(() => create?.click());
        expect(mocks.createPeriodicTaskMutateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            projectId: getTestProjectId(),
            prompt: 'Run the periodic review',
            runOnCreate: true,
            cadence: 'DAILY',
          })
        );
        expect(mocks.createWorkspaceMutateMock).not.toHaveBeenCalled();
      } finally {
        actFlushSync(() => root.unmount());
      }
    });
  }
);

it('explains why keyboard workspace creation is blocked while defaults are unavailable', async () => {
  mocks.settingsUnavailable = true;
  mocks.settingsError = new Error('Defaults failed');
  await act(() => {
    const { root, textarea } = renderForm();
    try {
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', metaKey: true })
      );
      expect(mocks.createWorkspaceMutateMock).not.toHaveBeenCalled();
      expect(mocks.toastErrorMock).toHaveBeenCalledWith("Couldn't load chat defaults");
    } finally {
      actFlushSync(() => root.unmount());
    }
  });
});

it('creates an agent with shared schedule fields and clears time and timezone for minute schedules', async () => {
  mocks.createPeriodicTaskMutateMock.mockRejectedValueOnce(
    new Error('Change schedule before retry')
  );
  const { container, root, textarea } = renderForm();
  try {
    actFlushSync(() =>
      [...container.querySelectorAll('div')]
        .find((element) => element.textContent === 'Create automation')
        ?.click()
    );
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    actFlushSync(() => {
      setter?.call(textarea, '  Review changes  ');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const time = container.querySelector('input[type="time"]');
    const timeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    actFlushSync(() => {
      timeSetter?.call(time, '09:30');
      time?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const create = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Create and run'
    );
    actFlushSync(() => create?.click());
    expect(mocks.createPeriodicTaskMutateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        prompt: 'Review changes',
        scheduledTime: '09:30',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
    );
    // The rejected request releases the form for a retry.
    await act(async () => undefined);
    actFlushSync(() => container.querySelector<HTMLInputElement>('[value=scheduled]')?.click());
    expect(create?.textContent).toBe('Create automation');
    actFlushSync(() =>
      container.querySelector<HTMLElement>('[data-select-value="EVERY_MINUTE"]')?.click()
    );
    expect(container.querySelector('input[type="time"]')).toBeNull();
    actFlushSync(() => create?.click());
    expect(mocks.createPeriodicTaskMutateMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        cadence: 'EVERY_MINUTE',
        scheduledTime: null,
        timezone: null,
        runOnCreate: false,
      })
    );
  } finally {
    actFlushSync(() => root.unmount());
  }
});

it('invalidates the created agent owner summary after Kanban creation', async () => {
  mocks.navigationSummaryInvalidate.mockClear();
  mocks.createPeriodicTaskMutateMock.mockResolvedValueOnce({ name: 'Agent', projectId: 'origin' });
  const { root, container, textarea } = renderForm();
  try {
    actFlushSync(() =>
      [...container.querySelectorAll('div')]
        .find((element) => element.textContent === 'Create automation')
        ?.click()
    );
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    actFlushSync(() => {
      setter?.call(textarea, 'Review changes');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    actFlushSync(() =>
      [...container.querySelectorAll('button')]
        .find((button) => button.textContent === 'Create and run')
        ?.click()
    );
    await act(async () => undefined);
    expect(mocks.navigationSummaryInvalidate).toHaveBeenCalledWith({ projectId: 'origin' });
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
  }
});

it('propagates a manual Codex account into the workspace launch request', () => {
  const { container, root } = renderForm();
  try {
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Choose Codex"]')?.click()
    );
    actFlushSync(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Workspace settings"]')?.click()
    );
    actFlushSync(() =>
      document.body.querySelector<HTMLButtonElement>('[aria-label="Choose Work account"]')?.click()
    );
    const launch = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'Launch'
    );
    actFlushSync(() => launch?.click());
    expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'CODEX', codexAccountId: 'work' })
    );
  } finally {
    actFlushSync(() => root.unmount());
    container.remove();
  }
});

it('preserves an in-memory draft and allows clearing its text while disk storage is unavailable', async () => {
  const first = renderForm();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  actFlushSync(() => {
    setter?.call(first.textarea, 'A task worth keeping');
    first.textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  actFlushSync(() =>
    first.textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  );
  actFlushSync(() => first.root.unmount());
  const second = renderForm();
  expect(second.textarea.value).toBe('A task worth keeping');
  await act(() => Promise.resolve());
  expect(second.container.querySelector('[role="alert"]')?.textContent).toContain(
    'could not be saved'
  );
  const discard = [...second.container.querySelectorAll('button')].find(
    (button) => button.textContent === 'Discard draft'
  );
  expect(discard).toBeUndefined();
  expect(second.container.textContent).not.toContain('Reset saved draft');
  actFlushSync(() => {
    setter?.call(second.textarea, '');
    second.textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  actFlushSync(() => second.root.unmount());
  const third = renderForm();
  expect(third.textarea.value).toBe('');
  actFlushSync(() => third.root.unmount());
});

it('restores prompt and provider choices after reopening', () => {
  const first = renderForm();
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  actFlushSync(() => {
    setValue?.call(first.textarea, 'Retain this task\nand its second line');
    first.textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  actFlushSync(() =>
    first.container.querySelector<HTMLButtonElement>('[aria-label="Choose Codex"]')?.click()
  );
  actFlushSync(() =>
    first.container.querySelector<HTMLButtonElement>('[aria-label="Choose model"]')?.click()
  );
  actFlushSync(() => first.root.unmount());
  const second = renderForm();
  expect(second.container.textContent).toContain('CODEX chosen-model');
  expect(second.textarea.value).toBe('Retain this task\nand its second line');
  actFlushSync(() => second.root.unmount());
});

it('keeps late attachment conversion in its original project after switching', async () => {
  let finish: (result: Awaited<ReturnType<typeof collectAttachments>>) => void = () => {
    throw new Error('Attachment conversion did not start');
  };
  collectAttachmentsMock.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  const mounted = renderForm();
  const input = mounted.container.querySelector<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'notes.txt')] });
  actFlushSync(() => input?.dispatchEvent(new Event('change', { bubbles: true })));
  expect(collectAttachmentsMock).toHaveBeenCalledWith({
    mode: 'images-and-text',
    files: input?.files,
  });
  await act(() => {
    mounted.root.render(
      createFormElement({
        projectId: 'attachment-destination',
        existingNames: [],
        onCancel: vi.fn(),
        onCreated: vi.fn(),
      })
    );
  });
  await act(() =>
    finish({
      attachments: [
        {
          id: 'late',
          name: 'notes.txt',
          type: 'text/plain',
          size: 1,
          data: 'x',
          contentType: 'text',
        },
      ],
      errors: [],
    })
  );
  expect(
    getWorkspaceCreationDraftSnapshot('attachment-destination').draft?.attachments ?? []
  ).toEqual([]);
  expect(getWorkspaceCreationDraftSnapshot(getTestProjectId()).draft?.attachments[0]?.data).toBe(
    'x'
  );
  actFlushSync(() => mounted.root.unmount());
});

it('blocks launch only while restoring and makes storage failure visible', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', { open: () => ({}) });
  const mounted = renderForm('blocked-form');
  try {
    const launch = [...mounted.container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Launch'
    );
    expect(launch?.disabled).toBe(true);
    expect(launch?.getAttribute('title')).toBe('Restoring draft');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(launch?.disabled).toBe(false);
    expect(mounted.container.querySelector('[role="alert"]')?.textContent).toContain(
      'could not be restored'
    );
  } finally {
    actFlushSync(() => mounted.root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

// Draft storage here can only time out; the board story PhoneNewWorkspaceFromDone
// covers the same focus after a successful restore from real IndexedDB.
it('takes focus once the draft restore ends on first open', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', { open: () => ({}) });
  // A project this module has never loaded, so the form opens while restoring.
  const mounted = renderForm(crypto.randomUUID());
  try {
    expect(mounted.textarea.disabled).toBe(true);
    expect(document.activeElement).not.toBe(mounted.textarea);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(mounted.textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(mounted.textarea);
  } finally {
    actFlushSync(() => mounted.root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('leaves focus where the user moved it while the draft restored', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('indexedDB', { open: () => ({}) });
  const mounted = renderForm(crypto.randomUUID());
  const elsewhere = document.createElement('button');
  document.body.append(elsewhere);
  try {
    elsewhere.focus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(mounted.textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(elsewhere);
  } finally {
    actFlushSync(() => mounted.root.unmount());
    elsewhere.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it('takes focus at once when the draft has already restored', () => {
  // The harness has already finished loading this project's draft.
  const mounted = renderForm();
  try {
    expect(mounted.textarea.disabled).toBe(false);
    expect(document.activeElement).toBe(mounted.textarea);
  } finally {
    actFlushSync(() => mounted.root.unmount());
  }
});

it('restores periodic schedules and explicit ratchet settings without applying later defaults', async () => {
  await expect(
    saveWorkspaceCreationDraft(getTestProjectId(), {
      ...createWorkspaceCreationDraft(),
      prompt: 'Periodic review',
      runOnCreate: false,
      mode: 'PERIODIC_TASK',
      cadence: 'WEEKLY',
      scheduledTime: '09:30',
      ratchetEnabled: true,
      ratchetInitialized: true,
    })
  ).rejects.toThrow('could not be saved');
  mocks.createPeriodicTaskMutateMock.mockRejectedValueOnce(new Error('Change mode before retry'));
  const mounted = renderForm();
  expect(mounted.textarea.value).toBe('Periodic review');
  expect(mounted.container.querySelector<HTMLInputElement>('input[type="time"]')?.value).toBe(
    '09:30'
  );
  actFlushSync(() =>
    [...mounted.container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Create automation')
      ?.click()
  );
  expect(mocks.createPeriodicTaskMutateMock).toHaveBeenCalledWith(
    expect.objectContaining({
      prompt: 'Periodic review',
      runOnCreate: false,
      cadence: 'WEEKLY',
      scheduledTime: '09:30',
    })
  );
  // The rejected request releases the form for a retry.
  await act(async () => undefined);
  actFlushSync(() =>
    [...mounted.container.querySelectorAll('div')]
      .find((element) => element.textContent === 'Launch as Standard Workspace')
      ?.click()
  );
  actFlushSync(() =>
    [...mounted.container.querySelectorAll('button')]
      .find((button) => button.textContent === 'Launch')
      ?.click()
  );
  expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledWith(
    expect.objectContaining({ ratchetEnabled: true })
  );
  actFlushSync(() => mounted.root.unmount());
});

it.each(['STANDARD', 'PERIODIC_TASK'] as const)(
  'isolates seeded event authoring from a saved %s draft and keeps user edits',
  async (mode) => {
    const projectId = getTestProjectId();
    const normal = {
      ...createWorkspaceCreationDraft(),
      prompt: 'Keep scheduled instructions',
      ratchetInitialized: true,
      mode,
    };
    await act(() => saveWorkspaceCreationDraft(projectId, normal).catch(() => undefined));
    await act(() => loadWorkspaceCreationDraft(`event-agent:${projectId}`).catch(() => undefined));
    const { container, root, onCancel, onCreated } = renderForm(projectId);
    const props = {
      key: 'event-authoring',
      projectId,
      existingNames: [],
      onCancel,
      onCreated,
      purpose: 'event-agent' as const,
    };
    actFlushSync(() => root.render(createFormElement(props)));
    const textarea = container.querySelector('textarea')!;
    expect(textarea.value).toContain('propose_automation');
    expect(container.querySelector('[aria-label="Choose launch mode"]')).toBeNull();
    expect(getWorkspaceCreationDraftSnapshot(projectId).draft).toEqual(normal);
    actFlushSync(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        textarea,
        'Propose my edited event'
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    actFlushSync(() => root.render(createFormElement(props)));
    expect(textarea.value).toBe('Propose my edited event');
    const launch = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'Start setup workspace'
    );
    actFlushSync(() => launch?.click());
    expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ projectId, initialPrompt: 'Propose my edited event' })
    );
    expect(mocks.createPeriodicTaskMutateMock).not.toHaveBeenCalled();
    expect(getWorkspaceCreationDraftSnapshot(projectId).draft).toEqual(normal);
  }
);
