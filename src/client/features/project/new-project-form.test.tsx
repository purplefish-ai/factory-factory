// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewProjectForm, type NewProjectFormProps } from './new-project-form';

vi.mock('react-router', () => ({
  Link: ({ children, to, ...rest }: { children: React.ReactNode; to: string }) =>
    createElement('a', { href: to, ...rest }, children),
}));

let container: HTMLElement;
let root: Root;

const baseProps: NewProjectFormProps = {
  error: '',
  orphaned: null,
  name: 'My App',
  setName: vi.fn(),
  parentDir: '',
  setParentDir: vi.fn(),
  previewPath: '/home/ada/factory-factory/projects/my-app',
  usesDefaultDirectory: true,
  blockReason: null,
  githubUser: 'octocat',
  isCheckingAuth: false,
  authError: null,
  isRetryingAuth: false,
  githubCliMissing: false,
  onRetryAuth: vi.fn(),
  onOpenTerminal: vi.fn(),
  createRepository: true,
  setWantsRepository: vi.fn(),
  visibility: 'private',
  setVisibility: vi.fn(),
  scriptType: 'command',
  setScriptType: vi.fn(),
  startupScript: '',
  setStartupScript: vi.fn(),
  idPrefix: 'new-create',
  onSubmit: vi.fn((event: React.FormEvent) => event.preventDefault()),
  canSubmit: true,
  isSubmitting: false,
  submitLabel: 'Create project',
  submittingLabel: 'Creating…',
};

async function render(props: Partial<NewProjectFormProps> = {}) {
  await act(async () => root.render(createElement(NewProjectForm, { ...baseProps, ...props })));
}

const checkbox = () => container.querySelector<HTMLElement>('#new-create-publish');
const submit = () => container.querySelector<HTMLButtonElement>('button[type="submit"]');

beforeEach(() => {
  vi.clearAllMocks();
  // Radix controls measure their size; jsdom has no ResizeObserver.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
  );
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('NewProjectForm', () => {
  it('previews the folder and links to the default directory setting', async () => {
    await render();

    expect(container.textContent).toContain('/home/ada/factory-factory/projects/my-app');
    const link = container.querySelector('a[href="/admin"]');
    expect(link?.textContent).toBe('Change default directory');
    // A new tab, so the typed name and startup script are not lost.
    expect(link?.getAttribute('target')).toBe('_blank');
  });

  it('does not offer the settings link when a parent directory was typed', async () => {
    await render({ usesDefaultDirectory: false });

    expect(container.querySelector('a[href="/admin"]')).toBeNull();
  });

  it('shows a private, checked repository option naming the account', async () => {
    await render();

    expect(checkbox()?.getAttribute('aria-checked')).toBe('true');
    expect(container.textContent).toContain('Create a private repository on GitHub as octocat');
    expect(
      container
        .querySelector<HTMLButtonElement>('#new-create-private')
        ?.getAttribute('aria-checked')
    ).toBe('true');
  });

  it('says public when public is chosen', async () => {
    await render({ visibility: 'public' });

    expect(container.textContent).toContain('Create a public repository on GitHub as octocat');
  });

  it('hides visibility when the box is unchecked', async () => {
    await render({ createRepository: false });

    expect(checkbox()?.getAttribute('aria-checked')).toBe('false');
    expect(container.querySelector('#new-create-public')).toBeNull();
  });

  it('disables the checkbox and offers sign-in when gh is not authenticated', async () => {
    const onOpenTerminal = vi.fn();
    await render({ githubUser: null, createRepository: false, onOpenTerminal });

    expect(checkbox()?.hasAttribute('disabled')).toBe(true);
    expect(container.textContent).toContain('Sign in to GitHub to create a repository');
    const login = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Open Terminal to Login')
    );
    await act(async () => login?.click());
    expect(onOpenTerminal).toHaveBeenCalledOnce();
  });

  it('turns the repository box off and on, and chooses Public', async () => {
    const setWantsRepository = vi.fn();
    const setVisibility = vi.fn();
    await render({ setWantsRepository, setVisibility });

    await act(async () => checkbox()?.click());
    expect(setWantsRepository).toHaveBeenCalledWith(false);

    await act(async () => container.querySelector<HTMLElement>('#new-create-public')?.click());
    expect(setVisibility).toHaveBeenCalledWith('public');
  });

  it('retries a failed auth check and shows the retry in flight', async () => {
    const onRetryAuth = vi.fn();
    await render({
      githubUser: null,
      authError: { message: 'gh is not responding' },
      onRetryAuth,
    });
    const retry = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retry');
    await act(async () => retry?.click());
    expect(onRetryAuth).toHaveBeenCalledOnce();

    await render({
      githubUser: null,
      authError: { message: 'gh is not responding' },
      onRetryAuth,
      isRetryingAuth: true,
    });
    expect(
      [...container.querySelectorAll('button')].find((b) => b.textContent === 'Retrying…')?.disabled
    ).toBe(true);
  });

  it('offers an install hint instead of a sign-in button when gh is missing', async () => {
    await render({ githubUser: null, createRepository: false, githubCliMissing: true });

    expect(container.textContent).toContain("The GitHub CLI (gh) isn't installed");
    expect(container.querySelector('a[href="https://cli.github.com"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Open Terminal to Login');
  });

  it('hides the loading spinner from assistive technology', async () => {
    await render({ githubUser: null, isCheckingAuth: true });

    // Only the spinner is on screen, beside the visible label.
    const spinner = container.querySelector('[aria-hidden="true"]');
    expect(spinner?.parentElement?.textContent).toContain('Checking GitHub authentication…');
  });

  it('waits for the auth check before showing the option', async () => {
    await render({ githubUser: null, isCheckingAuth: true });

    expect(container.textContent).toContain('Checking GitHub authentication…');
    expect(checkbox()).toBeNull();
  });

  it('shows a failed auth check with a retry', async () => {
    const onRetryAuth = vi.fn();
    await render({
      githubUser: null,
      authError: { message: 'gh is not responding' },
      onRetryAuth,
    });

    expect(container.textContent).toContain("Couldn't check GitHub authentication");
    expect(container.textContent).toContain('gh is not responding');
  });

  it('shows why creation is blocked and disables Create', async () => {
    await render({
      blockReason: 'That folder already has files. Use Local Path to add it as a project.',
      canSubmit: false,
      previewPath: null,
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('already has files');
    expect(submit()?.disabled).toBe(true);
  });

  it('keeps the banner for a GitHub repository that outlived its failed project', async () => {
    await render({
      orphaned: { url: 'https://github.com/octocat/my-app', message: 'slug collision' },
    });

    const banner = container.querySelector('[role="alert"]');
    expect(banner?.textContent).toContain("Couldn't create the project");
    expect(banner?.textContent).toContain('was not deleted');
    expect(banner?.textContent).toContain('slug collision');
    expect(banner?.querySelector('a')?.getAttribute('href')).toBe(
      'https://github.com/octocat/my-app'
    );
    // The local folder is gone, so Local Path cannot recover it; cloning can.
    expect(banner?.textContent).toContain('clone it from the GitHub URL tab');
    expect(banner?.textContent).not.toContain('Local Path');
  });

  it('submits through the form and shows the pending label', async () => {
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    await render({ onSubmit });
    await act(async () =>
      container
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    );
    expect(onSubmit).toHaveBeenCalledOnce();

    await render({ isSubmitting: true, canSubmit: false });
    expect(submit()?.textContent).toContain('Creating…');
  });

  it('reveals the parent directory field under Advanced', async () => {
    await render();
    expect(container.querySelector('#new-create-parent')).toBeNull();

    const advanced = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Advanced')
    );
    await act(async () => advanced?.click());

    expect(container.querySelector('#new-create-parent')).not.toBeNull();
  });
});
