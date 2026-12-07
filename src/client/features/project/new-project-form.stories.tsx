import type { Meta, StoryObj } from '@storybook/react';
import type { ComponentProps, FormEvent } from 'react';
import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { NewProjectForm } from './new-project-form';

type StoryArgs = ComponentProps<typeof NewProjectForm>;

function InteractiveForm(args: StoryArgs) {
  const [name, setName] = useState(args.name);
  const [createRepository, setCreateRepository] = useState(args.createRepository);
  const [visibility, setVisibility] = useState(args.visibility);
  const [scriptType, setScriptType] = useState(args.scriptType);
  const [startupScript, setStartupScript] = useState(args.startupScript);

  return (
    <div className="mx-auto w-full max-w-2xl rounded-md border bg-card p-6">
      <NewProjectForm
        {...args}
        name={name}
        setName={setName}
        createRepository={createRepository}
        setWantsRepository={setCreateRepository}
        visibility={visibility}
        setVisibility={setVisibility}
        scriptType={scriptType}
        setScriptType={setScriptType}
        startupScript={startupScript}
        setStartupScript={setStartupScript}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          args.onSubmit(event);
        }}
      />
    </div>
  );
}

const meta = {
  title: 'Projects/NewProjectForm',
  component: NewProjectForm,
  parameters: { layout: 'fullscreen' },
  tags: ['autodocs'],
  render: (args) => <InteractiveForm {...args} />,
  args: {
    error: '',
    orphaned: null,
    name: 'My App',
    setName: fn(),
    parentDir: '',
    setParentDir: fn(),
    previewPath: '/Users/ada/factory-factory/projects/my-app',
    usesDefaultDirectory: true,
    blockReason: null,
    githubUser: 'octocat',
    isCheckingAuth: false,
    authError: null,
    isRetryingAuth: false,
    githubCliMissing: false,
    onRetryAuth: fn(),
    onOpenTerminal: fn(),
    createRepository: true,
    setWantsRepository: fn(),
    visibility: 'private',
    setVisibility: fn(),
    scriptType: 'command',
    setScriptType: fn(),
    startupScript: '',
    setStartupScript: fn(),
    idPrefix: 'storybook',
    onSubmit: fn(),
    canSubmit: true,
    isSubmitting: false,
    submitLabel: 'Create project',
    submittingLabel: 'Creating…',
  },
} satisfies Meta<typeof NewProjectForm>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The repository box is checked by default and names the account and visibility. */
export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText(/create a private repository on github as/i)).toBeInTheDocument();
    await userEvent.click(canvas.getByLabelText('Public'));
    await expect(canvas.getByText(/create a public repository on github as/i)).toBeInTheDocument();
  },
};

export const RepositoryUnchecked: Story = { args: { createRepository: false } };

export const NotSignedInToGithub: Story = {
  args: { githubUser: null, createRepository: false },
  parameters: {
    docs: {
      description: {
        story:
          'The box is disabled and unchecked, with a way to sign in, so a missing `gh` never fails a project the user could create locally.',
      },
    },
  },
};

export const GithubCliNotInstalled: Story = {
  args: { githubUser: null, createRepository: false, githubCliMissing: true },
  parameters: {
    docs: {
      description: {
        story: 'Signing in cannot help, so the sign-in button is replaced by an install hint.',
      },
    },
  },
};

export const CheckingGithub: Story = { args: { githubUser: null, isCheckingAuth: true } };

export const GithubCheckFailed: Story = {
  args: {
    githubUser: null,
    createRepository: false,
    authError: { message: 'gh is not responding' },
  },
};

export const FolderHasFiles: Story = {
  args: {
    previewPath: null,
    canSubmit: false,
    blockReason: 'That folder already has files. Choose another name or parent directory.',
  },
};

export const GithubNameTaken: Story = {
  args: {
    canSubmit: false,
    blockReason:
      'That repository name is already taken on GitHub. Choose another name, or turn off repository creation.',
  },
};

export const Creating: Story = { args: { isSubmitting: true, canSubmit: false } };

export const CreationError: Story = { args: { error: 'Failed to create the first commit.' } };

export const OrphanedGithubRepository: Story = {
  args: {
    orphaned: { url: 'https://github.com/octocat/my-app', message: 'Unable to create project.' },
  },
  parameters: {
    docs: {
      description: {
        story:
          'The project failed after the GitHub repository was created. The repository is kept, and this banner says so until the form is submitted again.',
      },
    },
  },
};
