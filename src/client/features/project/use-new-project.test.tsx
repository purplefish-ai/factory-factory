// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FOLDER_HAS_FILES_MESSAGE,
  FOLDER_IS_REPOSITORY_MESSAGE,
  GITHUB_NAME_TAKEN_MESSAGE,
  useNewProject,
} from './use-new-project';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  toast: { warning: vi.fn(), info: vi.fn(), success: vi.fn(), error: vi.fn() },
  invalidateProjectLists: vi.fn(() => Promise.resolve()),
  invalidateProject: vi.fn(() => Promise.resolve()),
  suggest: vi.fn(),
  nameCheck: vi.fn(),
  createMutate: vi.fn(),
  createOptions: undefined as
    | undefined
    | {
        onSuccess: (result: unknown, variables?: unknown) => void;
        onError: (error: { message: string }) => void;
      },
  publish: vi.fn(),
}));

vi.mock('react-router', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('@/client/data/project-cache', () => ({
  invalidateProjectLists: mocks.invalidateProjectLists,
  invalidateProject: mocks.invalidateProject,
}));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    useUtils: () => ({ client: { project: { publishToGithub: { mutate: mocks.publish } } } }),
    project: {
      suggestNewLocation: { useQuery: (...args: unknown[]) => mocks.suggest(...args) },
      checkGithubRepoName: { useQuery: (...args: unknown[]) => mocks.nameCheck(...args) },
      createNew: {
        useMutation: (options: NonNullable<typeof mocks.createOptions>) => {
          // Real mutations always pass the variables; default them for brevity.
          mocks.createOptions = {
            onSuccess: (result, variables = { name: 'My App' }) =>
              options.onSuccess(result, variables),
            onError: options.onError,
          };
          return { mutate: mocks.createMutate, isPending: false };
        },
      },
    },
  },
}));

type Hook = ReturnType<typeof useNewProject>;
let current: Hook;
let root: Root;
let container: HTMLElement;

function Probe({
  githubUser,
  isCheckingAuth,
}: {
  githubUser: string | null;
  isCheckingAuth: boolean;
}) {
  current = useNewProject({ githubUser, isCheckingAuth });
  return null;
}

async function render(githubUser: string | null = 'octocat', isCheckingAuth = false) {
  await act(async () => root.render(createElement(Probe, { githubUser, isCheckingAuth })));
}

/** Types a name and lets the debounce settle. */
async function enterName(name: string) {
  await act(async () => current.setName(name));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
}

const available = { data: { path: '/projects/my-app', available: true }, isFetching: false };

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.suggest.mockReturnValue(available);
  mocks.nameCheck.mockReturnValue({ data: { availability: 'available' } });
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

describe('useNewProject', () => {
  it('cannot submit before a name is entered', async () => {
    await render();

    expect(current.canSubmit).toBe(false);
    expect(mocks.suggest).toHaveBeenCalledWith(
      { name: '', parentDir: undefined },
      expect.objectContaining({ enabled: false })
    );
  });

  it('previews the folder once the debounce settles, and can then submit', async () => {
    await render();
    await act(async () => current.setName('My App'));
    // Not settled yet: no preview, no submit.
    expect(current.previewPath).toBeNull();
    expect(current.canSubmit).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });

    expect(current.previewPath).toBe('/projects/my-app');
    expect(current.canSubmit).toBe(true);
    expect(mocks.suggest).toHaveBeenLastCalledWith(
      { name: 'My App', parentDir: undefined },
      expect.objectContaining({ enabled: true })
    );
  });

  it('blocks a folder that already has files, and says what to do', async () => {
    mocks.suggest.mockReturnValue({
      data: { path: '/projects/busy', available: false, isGitRepository: false },
      isFetching: false,
    });
    await render();
    await enterName('busy');

    expect(current.blockReason).toBe(FOLDER_HAS_FILES_MESSAGE);
    expect(current.canSubmit).toBe(false);
  });

  it('points an existing repository at Local Path', async () => {
    mocks.suggest.mockReturnValue({
      data: { path: '/projects/existing', available: false, isGitRepository: true },
      isFetching: false,
    });
    await render();
    await enterName('existing');

    expect(current.blockReason).toBe(FOLDER_IS_REPOSITORY_MESSAGE);
  });

  it('cannot submit while the GitHub sign-in check is still running', async () => {
    await render(null, true);
    await enterName('My App');
    expect(current.canSubmit).toBe(false);

    await render('octocat', false);
    expect(current.canSubmit).toBe(true);
  });

  it("blocks and explains a name the server's preview rejects", async () => {
    mocks.suggest.mockReturnValue({
      data: undefined,
      error: { message: 'Path /x is outside the project root /sandbox' },
      isFetching: false,
    });
    await render();
    await enterName('x');

    expect(current.blockReason).toContain('outside the project root');
    expect(current.canSubmit).toBe(false);
  });

  it('blocks a GitHub name that is taken, but only while creating the repository', async () => {
    mocks.nameCheck.mockReturnValue({ data: { availability: 'taken' } });
    await render();
    await enterName('My App');
    expect(current.blockReason).toBe(GITHUB_NAME_TAKEN_MESSAGE);

    await act(async () => current.setWantsRepository(false));
    expect(current.blockReason).toBeNull();
    expect(current.canSubmit).toBe(true);
  });

  it('waits for the GitHub name check before it allows creating the repository', async () => {
    mocks.nameCheck.mockReturnValue({ data: undefined, isFetching: true });
    await render();
    await enterName('My App');
    expect(current.canSubmit).toBe(false);

    mocks.nameCheck.mockReturnValue({ data: undefined, error: { message: 'offline' } });
    await render();
    expect(current.canSubmit).toBe(true);
  });

  it('does not ask GitHub about the name when gh is signed out, and turns repository creation off', async () => {
    await render(null);
    await enterName('My App');

    expect(current.createRepository).toBe(false);
    expect(mocks.nameCheck).toHaveBeenLastCalledWith(
      { name: 'My App' },
      expect.objectContaining({ enabled: false })
    );
  });

  it('creates a private repository by default and trims the name', async () => {
    await render();
    await enterName('  My App ');

    await act(async () => current.onSubmit({ preventDefault: vi.fn() } as never));

    expect(mocks.createMutate).toHaveBeenCalledWith({
      name: 'My App',
      parentDir: undefined,
      startupScriptCommand: undefined,
      startupScriptPath: undefined,
      github: { visibility: 'private' },
    });
  });

  it('sends public only when chosen, and no GitHub request when unchecked', async () => {
    await render();
    await enterName('My App');
    await act(async () => current.setVisibility('public'));
    await act(async () => current.onSubmit({ preventDefault: vi.fn() } as never));
    expect(mocks.createMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ github: { visibility: 'public' } })
    );

    await act(async () => current.setWantsRepository(false));
    await act(async () => current.onSubmit({ preventDefault: vi.fn() } as never));
    expect(mocks.createMutate).toHaveBeenLastCalledWith(
      expect.objectContaining({ github: undefined })
    );
  });

  it('passes a typed parent directory and the startup script', async () => {
    await render();
    await act(async () => {
      current.setParentDir(' /work ');
      current.setStartupScript('pnpm i');
    });
    await enterName('My App');

    await act(async () => current.onSubmit({ preventDefault: vi.fn() } as never));

    expect(mocks.createMutate).toHaveBeenCalledWith(
      expect.objectContaining({ parentDir: '/work', startupScriptCommand: 'pnpm i' })
    );
  });

  it('opens the new project after it is created', async () => {
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess({
        status: 'created',
        project: { id: 'p1', slug: 'my-app' },
        github: { status: 'created', url: 'https://github.com/octocat/my-app' },
        usedFallbackIdentity: false,
      })
    );

    expect(mocks.invalidateProjectLists).toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith('/projects/my-app');
    expect(mocks.toast.warning).not.toHaveBeenCalled();
    expect(mocks.toast.info).not.toHaveBeenCalled();
  });

  it('keeps a lasting notice with a publish action when the GitHub step failed', async () => {
    mocks.publish.mockResolvedValue({ url: 'https://github.com/octocat/my-app' });
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess({
        status: 'created',
        project: { id: 'p1', slug: 'my-app' },
        github: { status: 'failed', reason: 'Name already exists' },
        usedFallbackIdentity: false,
      })
    );

    expect(mocks.navigate).toHaveBeenCalledWith('/projects/my-app');
    const [message, options] = mocks.toast.warning.mock.calls[0] as [
      string,
      { duration: number; action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe(
      "Project created. Couldn't create the GitHub repository: Name already exists"
    );
    expect(options.duration).toBe(Number.POSITIVE_INFINITY);
    expect(options.action.label).toBe('Publish to GitHub');

    await act(async () => options.action.onClick());
    expect(mocks.publish).toHaveBeenCalledWith({ projectId: 'p1', visibility: 'private' });
    expect(mocks.toast.success).toHaveBeenCalledWith(
      'Published to GitHub: https://github.com/octocat/my-app'
    );
    // The project's cached GitHub owner and name are stale until refetched.
    expect(mocks.invalidateProject).toHaveBeenCalledWith(expect.anything(), 'p1');
  });

  it('retries publishing with the visibility the user chose', async () => {
    mocks.publish.mockResolvedValue({ url: null });
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess(
        {
          status: 'created',
          project: { id: 'p1', slug: 'my-app' },
          github: { status: 'failed', reason: 'x' },
          usedFallbackIdentity: false,
        },
        { name: 'My App', github: { visibility: 'public' } }
      )
    );
    const options = mocks.toast.warning.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };

    await act(async () => options.action.onClick());

    expect(mocks.publish).toHaveBeenCalledWith({ projectId: 'p1', visibility: 'public' });
  });

  it('reports a failed publish retry', async () => {
    mocks.publish.mockRejectedValue(new Error('rate limited'));
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess({
        status: 'created',
        project: { id: 'p1', slug: 'my-app' },
        github: { status: 'failed', reason: 'x' },
        usedFallbackIdentity: false,
      })
    );
    const options = mocks.toast.warning.mock.calls[0]?.[1] as {
      action: { onClick: () => void };
    };

    await act(async () => options.action.onClick());

    expect(mocks.toast.error).toHaveBeenCalledWith("Couldn't publish to GitHub. rate limited");
  });

  it('mentions the placeholder git author', async () => {
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess({
        status: 'created',
        project: { id: 'p1', slug: 'my-app' },
        github: { status: 'skipped' },
        usedFallbackIdentity: true,
      })
    );

    expect(mocks.toast.info).toHaveBeenCalledWith(expect.stringContaining('placeholder author'));
  });

  it('stays on the form and keeps a banner when the project failed after the GitHub repository was made', async () => {
    await render();
    await act(async () =>
      mocks.createOptions?.onSuccess({
        status: 'registration_failed',
        error: 'slug collision',
        orphanedGithubRepository: { url: 'https://github.com/octocat/my-app' },
      })
    );

    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(current.orphaned).toEqual({
      url: 'https://github.com/octocat/my-app',
      message: 'slug collision',
    });

    // Submitting again clears the banner.
    await enterName('another');
    await act(async () => current.onSubmit({ preventDefault: vi.fn() } as never));
    expect(current.orphaned).toBeNull();
  });

  it('shows a creation error from the server', async () => {
    await render();
    await act(async () => mocks.createOptions?.onError({ message: 'has files' }));

    expect(current.error).toBe('has files');
  });
});
