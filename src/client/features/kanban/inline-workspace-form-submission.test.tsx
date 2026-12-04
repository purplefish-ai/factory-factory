import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { CreatedWorkspace } from '@/client/data/workspace-cache-helpers';
import { createOptimisticWorkspaceSummary } from '@/client/lib/workspace-summary';
import { actFlushSync } from '@/test-utils/react-act';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
// @vitest-environment jsdom
import {
  type CreateWorkspaceRequest,
  getTestProjectId,
  lastCreateWorkspaceRequest,
  mocks,
  renderForm,
} from './inline-workspace-form.test-harness';
import {
  createWorkspaceCreationDraft,
  getWorkspaceCreationDraftSnapshot,
  saveWorkspaceCreationDraft,
} from './workspace-creation-draft-storage';

function launch(container: HTMLElement, label = 'Launch') {
  const button = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === label
  );
  expect(button).toBeDefined();
  actFlushSync(() => button?.click());
}

/** What `useCreateWorkspace` reports once the caches hold the created workspace. */
function succeed(request: CreateWorkspaceRequest, id: string) {
  request.options.onCreated?.(
    unsafeCoerce<CreatedWorkspace>(
      createOptimisticWorkspaceSummary({
        id,
        projectId: request.input.projectId,
        name: request.input.name,
        ratchetEnabled: false,
      })
    ),
    request.meta
  );
}

/** What `useCreateWorkspace` reports once the optimistic row is gone. */
function fail(request: CreateWorkspaceRequest, message: string) {
  request.options.onFailed?.(new Error(message), request.meta);
}

/** An automation request the test settles. */
function automationRequest() {
  let settle!: {
    resolve: (task: { name: string; projectId: string }) => void;
    reject: (error: Error) => void;
  };
  mocks.createPeriodicTaskMutateMock.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        settle = { resolve, reject };
      })
  );
  return {
    resolve: (task: { name: string; projectId: string }) => act(async () => settle.resolve(task)),
    reject: (error: Error) => act(async () => settle.reject(error)),
  };
}

describe('workspace creation submission recovery', () => {
  it('reports a failed launch once, inline in the composer rather than also as a toast', () => {
    mocks.toastErrorMock.mockClear();
    const form = renderForm();
    try {
      launch(form.container);
      actFlushSync(() => fail(lastCreateWorkspaceRequest(), 'boom'));
      const alerts = [...form.container.querySelectorAll('[role=alert]')].map(
        (alert) => alert.textContent
      );
      expect(alerts.filter((text) => text?.includes('boom'))).toEqual([
        "Couldn't create workspace. boom",
      ]);
      expect(mocks.toastErrorMock).not.toHaveBeenCalled();
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it('leaves navigation to the selected launch when the request succeeds after unmount', async () => {
    const onLaunching = vi.fn();
    const form = renderForm(getTestProjectId(), { onLaunching });
    try {
      launch(form.container);
      const request = lastCreateWorkspaceRequest();
      // The hook shows the row and selects it before the request goes out.
      expect(request.options).toMatchObject({ optimistic: true, onLaunching });
      expect(request.meta).toMatchObject({ projectId: getTestProjectId() });
      // Navigation unmounts the composer, but the request still completes.
      actFlushSync(() => form.root.unmount());
      await act(async () => succeed(request, 'created-immediately'));
      expect(form.onCreated).not.toHaveBeenCalled();
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it.each([
    ['without an immediate selection, opens the created workspace', false, ['created']],
    ['with an immediate selection, leaves navigation to the selected launch', true, []],
  ])('%s once the open form closes', async (_name, selectsImmediately, opened) => {
    const form = renderForm(getTestProjectId(), {
      onLaunching: selectsImmediately ? vi.fn() : undefined,
    });
    try {
      launch(form.container);
      await act(async () => succeed(lastCreateWorkspaceRequest(), 'created'));
      expect(vi.mocked(form.onCreated).mock.calls.map(([id]) => id)).toEqual(opened);
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it('explains an explicit disk failure after production storage clears the draft in memory', async () => {
    // The harness deliberately stubs IndexedDB unavailable; retain the real logical clear.
    await expect(
      saveWorkspaceCreationDraft(getTestProjectId(), {
        ...createWorkspaceCreationDraft(),
        prompt: 'Create this task',
      })
    ).rejects.toThrow('could not be saved');
    const form = renderForm();
    try {
      launch(form.container);
      const request = lastCreateWorkspaceRequest();
      await act(async () => succeed(request, 'created'));
      expect(getWorkspaceCreationDraftSnapshot(request.input.projectId).draft).toBeNull();
      expect(form.container.textContent).toContain('Task created');
      expect(form.container.textContent).toContain('saved draft may reappear after a refresh');
      expect(form.container.textContent).not.toContain('Discard draft');
      expect(form.onCreated).not.toHaveBeenCalled();
      expect(
        [...form.container.querySelectorAll('button')].find((button) =>
          ['Launch', 'Create automation'].includes(button.textContent ?? '')
        )?.disabled
      ).toBe(false);
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it('reports an automation failure inline while open and as a toast once closed', async () => {
    mocks.toastErrorMock.mockClear();
    await expect(
      saveWorkspaceCreationDraft(getTestProjectId(), {
        ...createWorkspaceCreationDraft(),
        mode: 'PERIODIC_TASK',
        cadence: 'EVERY_FIVE_MINUTES',
        prompt: 'Nightly review',
      })
    ).rejects.toThrow('could not be saved');
    const form = renderForm();
    try {
      const first = automationRequest();
      launch(form.container, 'Create automation');
      await first.reject(new Error('boom'));
      expect(
        [...form.container.querySelectorAll('[role=alert]')].map((alert) => alert.textContent)
      ).toContain("Couldn't create automation. boom");
      expect(mocks.toastErrorMock).not.toHaveBeenCalled();

      const retry = automationRequest();
      launch(form.container, 'Create automation');
      actFlushSync(() => form.root.unmount());
      await retry.reject(new Error('late'));
      expect(mocks.toastErrorMock).toHaveBeenCalledTimes(1);
      expect(mocks.toastErrorMock).toHaveBeenCalledWith("Couldn't create automation. late");
    } finally {
      if (form.container.isConnected) {
        actFlushSync(() => form.root.unmount());
      }
    }
  });

  it('preserves a newer draft when a submitted periodic task succeeds late', async () => {
    await expect(
      saveWorkspaceCreationDraft(getTestProjectId(), {
        ...createWorkspaceCreationDraft(),
        mode: 'PERIODIC_TASK',
        cadence: 'EVERY_FIVE_MINUTES',
        prompt: 'Retained periodic review',
      })
    ).rejects.toThrow('could not be saved');
    const form = renderForm();
    try {
      const request = automationRequest();
      launch(form.container, 'Create automation');
      expect(mocks.createPeriodicTaskMutateMock).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'Retained periodic review' })
      );
      const newer = {
        ...createWorkspaceCreationDraft(),
        prompt: 'A newer task',
        ratchetInitialized: true,
      };
      await act(async () => {
        await expect(saveWorkspaceCreationDraft(getTestProjectId(), newer)).rejects.toThrow(
          'could not be saved'
        );
      });
      const revisionBeforeSuccess =
        getWorkspaceCreationDraftSnapshot(getTestProjectId()).draft?.revision;
      await request.resolve({ name: 'Periodic review', projectId: getTestProjectId() });
      expect(getWorkspaceCreationDraftSnapshot(getTestProjectId()).draft?.revision).toBe(
        revisionBeforeSuccess
      );
      expect(getWorkspaceCreationDraftSnapshot(getTestProjectId()).draft?.prompt).toBe(
        'A newer task'
      );
      expect(form.onCancel).not.toHaveBeenCalled();
      expect(
        [...form.container.querySelectorAll('button')].find((button) =>
          ['Launch', 'Create automation'].includes(button.textContent ?? '')
        )?.disabled
      ).toBe(false);
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it('retains instructions, attachments and launch choices beside a request error and retries them', async () => {
    const attachments = [
      {
        id: 'notes',
        name: 'notes.txt',
        type: 'text/plain',
        size: 4,
        data: 'text',
        contentType: 'text' as const,
      },
    ];
    await expect(
      saveWorkspaceCreationDraft(getTestProjectId(), {
        ...createWorkspaceCreationDraft(),
        prompt: 'Keep all of this task',
        attachments,
      })
    ).rejects.toThrow('could not be saved');
    const form = renderForm();
    try {
      actFlushSync(() =>
        form.container.querySelector<HTMLButtonElement>('[aria-label="Choose Codex"]')?.click()
      );
      launch(form.container);
      // The setup card in Working owns progress; To Do must not keep a second copy.
      expect(form.textarea.closest('[hidden]')).not.toBeNull();
      actFlushSync(() => fail(lastCreateWorkspaceRequest(), 'Git is unavailable'));
      expect(form.textarea.closest('[hidden]')).toBeNull();
      expect(form.container.querySelector('textarea')?.value).toBe('Keep all of this task');
      expect(
        [...form.container.querySelectorAll('[role="alert"]')].some((el) =>
          el.textContent?.includes('Git is unavailable')
        )
      ).toBe(true);
      expect(getWorkspaceCreationDraftSnapshot(getTestProjectId()).draft?.attachments).toEqual(
        attachments
      );
      launch(form.container);
      expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledTimes(2);
      expect(mocks.createWorkspaceMutateMock.mock.calls[1]?.[0]).toMatchObject({
        initialPrompt: 'Keep all of this task',
        initialAttachments: attachments,
        provider: 'CODEX',
      });
      expect(
        [...form.container.querySelectorAll('[role="alert"]')].some((el) =>
          el.textContent?.includes('Git is unavailable')
        )
      ).toBe(false);
    } finally {
      actFlushSync(() => form.root.unmount());
    }
  });

  it('keeps a pending request across remount and displays its eventual failure in the resumed form', async () => {
    await expect(
      saveWorkspaceCreationDraft(getTestProjectId(), {
        ...createWorkspaceCreationDraft(),
        prompt: 'Pending task',
      })
    ).rejects.toThrow('could not be saved');
    const first = renderForm();
    launch(first.container);
    const original = lastCreateWorkspaceRequest();
    actFlushSync(() => first.root.unmount());
    const resumed = renderForm();
    try {
      expect(resumed.textarea.closest('[hidden]')).not.toBeNull();
      launch(resumed.container);
      expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledTimes(1);
      actFlushSync(() => fail(original, 'Creation interrupted'));
      expect(resumed.textarea.value).toBe('Pending task');
      expect(
        [...resumed.container.querySelectorAll('[role="alert"]')].some((el) =>
          el.textContent?.includes('Creation interrupted')
        )
      ).toBe(true);
      launch(resumed.container);
      expect(mocks.createWorkspaceMutateMock).toHaveBeenCalledTimes(2);
    } finally {
      actFlushSync(() => resumed.root.unmount());
    }
  });
});
