import type { Meta, StoryObj } from '@storybook/react';
import { expect, userEvent, within } from 'storybook/test';
import type { AgentMessage, ToolSequence } from '@/lib/chat-protocol';
import {
  SAMPLE_BASH_COMMANDS,
  SAMPLE_BASH_OUTPUTS,
  SAMPLE_FILE_CONTENTS,
  SAMPLE_FILE_PATHS,
} from '@/lib/claude.fixture';
import { ToolInfoRenderer, ToolSequenceGroup } from './tool-renderers';

// =============================================================================
// Helper Functions for Creating Messages
// =============================================================================

function createToolUseClaudeMessage(
  toolName: string,
  input: Record<string, unknown>,
  toolId = `toolu_${Date.now()}`
): AgentMessage {
  return {
    type: 'stream_event',
    timestamp: new Date().toISOString(),
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: toolId,
        name: toolName,
        input,
      },
    },
  };
}

function createToolResultClaudeMessage(
  toolUseId: string,
  content: string,
  isError = false
): AgentMessage {
  return {
    type: 'stream_event',
    timestamp: new Date().toISOString(),
    event: {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_result',
        tool_use_id: toolUseId,
        content,
        is_error: isError,
      },
    },
  };
}

const SAMPLE_CODEX_FILE_CHANGE_PAYLOAD = {
  type: 'fileChange',
  id: 'call_filechange_123',
  status: 'completed',
  changes: [
    {
      path: '/Users/developer/project/src/components/workspace-panel-context.tsx',
      kind: {
        type: 'update',
        move_path: null,
      },
      diff: "@@ -10,2 +10,3 @@\n import { z } from 'zod';\n+import { useIsMobile } from '@/hooks/use-mobile';\n",
    },
    {
      path: '/Users/developer/project/src/components/agent-activity/file-change-renderer.tsx',
      kind: {
        type: 'create',
        move_path: null,
      },
    },
    {
      path: '/Users/developer/project/src/legacy/old-panel.tsx',
      kind: {
        type: 'delete',
        move_path: null,
      },
    },
  ],
} as const;

function createSampleCodexFileChangeInput(): Record<string, unknown> {
  return {
    type: SAMPLE_CODEX_FILE_CHANGE_PAYLOAD.type,
    id: SAMPLE_CODEX_FILE_CHANGE_PAYLOAD.id,
    status: SAMPLE_CODEX_FILE_CHANGE_PAYLOAD.status,
    changes: SAMPLE_CODEX_FILE_CHANGE_PAYLOAD.changes.map((change) => ({
      path: change.path,
      kind: {
        type: change.kind.type,
        move_path: change.kind.move_path,
      },
      ...('diff' in change ? { diff: change.diff } : {}),
    })),
  };
}

// =============================================================================
// ToolInfoRenderer Meta
// =============================================================================

const meta = {
  title: 'Chat/Tools/ToolRenderers',
  component: ToolInfoRenderer,
  parameters: {
    layout: 'padded',
  },
  tags: ['autodocs'],
  argTypes: {
    defaultOpen: {
      control: 'boolean',
      description: 'Whether the collapsible is open by default',
    },
  },
} satisfies Meta<typeof ToolInfoRenderer>;

export default meta;
type Story = StoryObj<typeof meta>;

// =============================================================================
// Tool Use Stories - Read Tool
// =============================================================================

export const ToolUseRead: Story = {
  args: {
    message: createToolUseClaudeMessage('Read', {
      file_path: SAMPLE_FILE_PATHS.typescript,
    }),
    defaultOpen: true,
  },
};

export const ToolUseReadWithOffset: Story = {
  args: {
    message: createToolUseClaudeMessage('Read', {
      file_path: SAMPLE_FILE_PATHS.typescript,
      offset: 10,
      limit: 50,
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Write Tool
// =============================================================================

export const ToolUseWrite: Story = {
  args: {
    message: createToolUseClaudeMessage('Write', {
      file_path: SAMPLE_FILE_PATHS.typescript,
      content: SAMPLE_FILE_CONTENTS.typescript,
    }),
    defaultOpen: true,
  },
};

export const ToolUseWriteShort: Story = {
  args: {
    message: createToolUseClaudeMessage('Write', {
      file_path: '/Users/developer/project/.env',
      content: 'DATABASE_URL=postgres://localhost:5432/mydb\nAPI_KEY=secret',
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Edit Tool
// =============================================================================

export const ToolUseEdit: Story = {
  args: {
    message: createToolUseClaudeMessage('Edit', {
      file_path: SAMPLE_FILE_PATHS.typescript,
      old_string: "variant = 'primary'",
      new_string: "variant = 'secondary'",
    }),
    defaultOpen: true,
  },
};

export const ToolUseEditMultiLine: Story = {
  args: {
    message: createToolUseClaudeMessage('Edit', {
      file_path: SAMPLE_FILE_PATHS.typescript,
      old_string: `interface ButtonProps {
  label: string;
  onClick: () => void;
}`,
      new_string: `interface ButtonProps {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
}`,
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Bash Tool
// =============================================================================

export const ToolUseBash: Story = {
  args: {
    message: createToolUseClaudeMessage('Bash', {
      command: SAMPLE_BASH_COMMANDS.gitStatus,
      description: 'Check git repository status',
    }),
    defaultOpen: true,
  },
};

export const ToolUseBashComplex: Story = {
  args: {
    message: createToolUseClaudeMessage('Bash', {
      command: 'find . -name "*.ts" -type f | xargs grep -l "export function" | head -20',
      description: 'Find TypeScript files with exported functions',
    }),
    defaultOpen: true,
  },
};

export const ToolUseBashNoDescription: Story = {
  args: {
    message: createToolUseClaudeMessage('Bash', {
      command: 'npm install',
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Glob Tool
// =============================================================================

export const ToolUseGlob: Story = {
  args: {
    message: createToolUseClaudeMessage('Glob', {
      pattern: '**/*.tsx',
      path: '/Users/developer/project/src',
    }),
    defaultOpen: true,
  },
};

export const ToolUseGlobNoPath: Story = {
  args: {
    message: createToolUseClaudeMessage('Glob', {
      pattern: '**/Button*.{ts,tsx}',
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Grep Tool
// =============================================================================

export const ToolUseGrep: Story = {
  args: {
    message: createToolUseClaudeMessage('Grep', {
      pattern: 'export function',
      path: '/Users/developer/project/src',
      glob: '*.ts',
    }),
    defaultOpen: true,
  },
};

export const ToolUseGrepRegex: Story = {
  args: {
    message: createToolUseClaudeMessage('Grep', {
      pattern: 'use[A-Z][a-zA-Z]+\\(',
      path: '/Users/developer/project/src/hooks',
    }),
    defaultOpen: true,
  },
};

// =============================================================================
// Tool Use Stories - Unknown Tool
// =============================================================================

export const ToolUseUnknown: Story = {
  args: {
    message: createToolUseClaudeMessage('CustomTool', {
      param1: 'value1',
      param2: 123,
      nested: { key: 'value' },
    }),
    defaultOpen: true,
  },
};

/** A subagent launch; parameters it does not show sit in a collapsed disclosure. */
export const ToolUseTaskWithParameters: Story = {
  args: {
    message: createToolUseClaudeMessage('Task', {
      subagent_type: 'Explore',
      description: 'Find the tool renderers',
      prompt: 'List every component under agent-activity that renders a <pre> block.',
      run_in_background: true,
    }),
    defaultOpen: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const parameters = await canvas.findByRole('button', { name: 'Additional parameters' });
    await expect(parameters).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(parameters);
    await expect(canvas.getByText(/"run_in_background": true/)).toBeVisible();
    await expect(canvas.queryByText(/"prompt"/)).not.toBeInTheDocument();
  },
};

/** A Codex run: the command wraps; its argv and other parameters are collapsed. */
export const ToolUseRunWithArguments: Story = {
  args: {
    message: createToolUseClaudeMessage('Run pnpm test', {
      command: ['pnpm', 'test', '--', 'src/client/components/disclosure.test.tsx'],
      cwd: '/workspace/factory-factory',
      timeout_ms: 120_000,
    }),
    defaultOpen: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByRole('button', { name: 'Invocation args' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Additional parameters' }));
    await expect(canvas.getByText(/"timeout_ms": 120000/)).toBeVisible();
  },
};

export const ToolUseFileChange: Story = {
  args: {
    message: createToolUseClaudeMessage('fileChange', createSampleCodexFileChangeInput()),
    defaultOpen: true,
  },
};

/** Agent input that does not match the tool's schema shows as raw JSON instead of crashing. */
export const ToolUseMalformedInput: Story = {
  args: {
    message: createToolUseClaudeMessage('TodoWrite', { todos: 'not a list' }),
    defaultOpen: true,
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByText(/"todos": "not a list"/)).toBeVisible();
  },
};

// =============================================================================
// Tool Result Stories
// =============================================================================

export const ToolResultSuccess: Story = {
  args: {
    message: createToolResultClaudeMessage('toolu_123', SAMPLE_FILE_CONTENTS.typescript),
    defaultOpen: true,
  },
};

export const ToolResultError: Story = {
  args: {
    message: createToolResultClaudeMessage(
      'toolu_456',
      "Error: ENOENT: no such file or directory, open '/nonexistent/path.ts'",
      true
    ),
    defaultOpen: true,
  },
};

export const ToolResultLongOutput: Story = {
  args: {
    message: createToolResultClaudeMessage(
      'toolu_789',
      `${SAMPLE_BASH_OUTPUTS.npmInstall}\n\n` +
        `Additional packages installed:\n${'  - typescript@5.0.0\n'.repeat(50)}`
    ),
    defaultOpen: true,
  },
};

export const ToolResultJson: Story = {
  args: {
    message: createToolResultClaudeMessage(
      'toolu_json',
      JSON.stringify(
        {
          files: [
            '/Users/developer/project/src/components/Button.tsx',
            '/Users/developer/project/src/components/Input.tsx',
            '/Users/developer/project/src/components/Card.tsx',
          ],
          count: 3,
        },
        null,
        2
      )
    ),
    defaultOpen: true,
  },
};

export const ToolResultBashSuccess: Story = {
  args: {
    message: createToolResultClaudeMessage('toolu_bash', SAMPLE_BASH_OUTPUTS.npmTest),
    defaultOpen: true,
  },
};

export const ToolResultFileChange: Story = {
  args: {
    message: createToolResultClaudeMessage(
      'toolu_file_change',
      JSON.stringify(SAMPLE_CODEX_FILE_CHANGE_PAYLOAD, null, 2)
    ),
    defaultOpen: true,
  },
};

export const ToolResultFileChangeLikeNestedJson: Story = {
  args: {
    message: createToolResultClaudeMessage(
      'toolu_file_change_nested',
      JSON.stringify(
        {
          type: 'analysis',
          result: {
            type: 'fileChange',
            changes: [
              {
                path: '/Users/developer/project/src/components/workspace-panel-context.tsx',
                kind: { type: 'update', move_path: null },
              },
            ],
          },
        },
        null,
        2
      )
    ),
    defaultOpen: true,
  },
};

// =============================================================================
// Collapsed States
// =============================================================================

export const ToolUseCollapsed: Story = {
  args: {
    message: createToolUseClaudeMessage('Read', {
      file_path: SAMPLE_FILE_PATHS.typescript,
    }),
    defaultOpen: false,
  },
};

export const ToolResultCollapsed: Story = {
  args: {
    message: createToolResultClaudeMessage('toolu_123', SAMPLE_FILE_CONTENTS.typescript),
    defaultOpen: false,
  },
};

// =============================================================================
// Composite Stories
// =============================================================================

const defaultMessage = createToolUseClaudeMessage('Read', {
  file_path: SAMPLE_FILE_PATHS.typescript,
});

export const AllToolTypes: Story = {
  args: {
    message: defaultMessage,
    defaultOpen: true,
  },
  render: () => (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium mb-2">Read Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Read', {
            file_path: SAMPLE_FILE_PATHS.typescript,
          })}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Write Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Write', {
            file_path: '/Users/developer/project/new-file.ts',
            content: 'export const newFile = true;',
          })}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Edit Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Edit', {
            file_path: SAMPLE_FILE_PATHS.typescript,
            old_string: 'const',
            new_string: 'let',
          })}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Bash Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Bash', {
            command: 'npm test',
            description: 'Run tests',
          })}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Glob Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Glob', {
            pattern: '**/*.tsx',
            path: '/Users/developer/project',
          })}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Grep Tool</h3>
        <ToolInfoRenderer
          message={createToolUseClaudeMessage('Grep', {
            pattern: 'export function',
            path: '/Users/developer/project/src',
          })}
          defaultOpen={true}
        />
      </div>
    </div>
  ),
};

export const ToolResultStates: Story = {
  args: {
    message: defaultMessage,
    defaultOpen: true,
  },
  render: () => (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium mb-2">Success Result</h3>
        <ToolInfoRenderer
          message={createToolResultClaudeMessage(
            'toolu_1',
            `File read successfully:\n${SAMPLE_FILE_CONTENTS.typescript.slice(0, 200)}`
          )}
          defaultOpen={true}
        />
      </div>
      <div>
        <h3 className="text-sm font-medium mb-2">Error Result</h3>
        <ToolInfoRenderer
          message={createToolResultClaudeMessage('toolu_2', 'Error: Permission denied', true)}
          defaultOpen={true}
        />
      </div>
    </div>
  ),
};

// =============================================================================
// ToolSequenceGroup Stories
// =============================================================================

/**
 * Creates a ToolSequence for testing.
 */
function createToolSequence(
  tools: Array<{ name: string; input: Record<string, unknown>; result?: string; isError?: boolean }>
): ToolSequence {
  const pairedCalls: Array<{
    id: string;
    name: string;
    input: Record<string, unknown>;
    status: 'pending' | 'success' | 'error';
    result?: { content: string; isError: boolean };
  }> = [];

  for (const tool of tools) {
    const toolId = `toolu_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const status: 'pending' | 'success' | 'error' =
      tool.result !== undefined ? (tool.isError ? 'error' : 'success') : 'pending';

    pairedCalls.push({
      id: toolId,
      name: tool.name,
      input: tool.input,
      status,
      result:
        tool.result !== undefined
          ? { content: tool.result, isError: tool.isError ?? false }
          : undefined,
    });
  }

  return {
    type: 'tool_sequence',
    id: `tool-seq-${Date.now()}`,
    pairedCalls,
  };
}

export const ToolSequenceGroupBasic: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={false}
      sequence={createToolSequence([
        {
          name: 'Read',
          input: { file_path: '/project/src/Button.tsx' },
          result: SAMPLE_FILE_CONTENTS.typescript,
        },
        {
          name: 'Read',
          input: { file_path: '/project/src/Input.tsx' },
          result: 'export function Input() {}',
        },
        { name: 'Bash', input: { command: 'npm test' }, result: SAMPLE_BASH_OUTPUTS.npmTest },
      ])}
    />
  ),
};

export const ToolSequenceGroupExpanded: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={true}
      sequence={createToolSequence([
        {
          name: 'Read',
          input: { file_path: '/project/src/Button.tsx' },
          result: SAMPLE_FILE_CONTENTS.typescript,
        },
        {
          name: 'Edit',
          input: { file_path: '/project/src/Button.tsx', old_string: 'const', new_string: 'let' },
          result: 'File edited successfully',
        },
        { name: 'Bash', input: { command: 'npm test' }, result: SAMPLE_BASH_OUTPUTS.npmTest },
      ])}
    />
  ),
};

export const ToolSequenceGroupWithErrors: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={false}
      sequence={createToolSequence([
        {
          name: 'Read',
          input: { file_path: '/project/src/valid.ts' },
          result: 'export const valid = true;',
        },
        {
          name: 'Read',
          input: { file_path: '/project/src/missing.ts' },
          result: 'Error: ENOENT: no such file',
          isError: true,
        },
        {
          name: 'Read',
          input: { file_path: '/project/src/another.ts' },
          result: 'export const another = 42;',
        },
      ])}
    />
  ),
};

export const ToolSequenceGroupPending: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={false}
      sequence={createToolSequence([
        { name: 'Read', input: { file_path: '/project/src/file1.ts' }, result: 'content 1' },
        { name: 'Read', input: { file_path: '/project/src/file2.ts' } }, // No result = pending
        { name: 'Read', input: { file_path: '/project/src/file3.ts' } }, // No result = pending
      ])}
    />
  ),
};

export const ToolSequenceGroupManyTools: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={false}
      sequence={createToolSequence([
        { name: 'Glob', input: { pattern: '**/*.ts' }, result: '["/a.ts", "/b.ts"]' },
        { name: 'Read', input: { file_path: '/a.ts' }, result: 'export const a = 1;' },
        { name: 'Read', input: { file_path: '/b.ts' }, result: 'export const b = 2;' },
        {
          name: 'Edit',
          input: { file_path: '/a.ts', old_string: '1', new_string: '2' },
          result: 'ok',
        },
        { name: 'Bash', input: { command: 'npm test' }, result: 'pass' },
        { name: 'Bash', input: { command: 'npm build' }, result: 'done' },
      ])}
    />
  ),
};

export const ToolSequenceGroupWithFileChange: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      defaultOpen={true}
      sequence={createToolSequence([
        {
          name: 'fileChange',
          input: createSampleCodexFileChangeInput(),
          result: JSON.stringify(SAMPLE_CODEX_FILE_CHANGE_PAYLOAD, null, 2),
        },
      ])}
    />
  ),
};

/** Groups of one activity kind reuse that kind's icon in the collapsed header. */
export const ToolSequenceGroupCommands: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        { name: 'Bash', input: { command: 'pnpm test' }, result: 'Tests passed' },
        { name: 'Bash', input: { command: 'pnpm typecheck' }, result: 'No errors' },
      ])}
    />
  ),
};

/** Adapter-provided activity titles follow the same sentence casing as built-in tools. */
export const ToolSequenceGroupSentenceCase: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        { name: 'Bash', input: { command: 'pnpm test' }, result: 'Tests passed' },
        { name: 'Bash', input: { command: 'git status' }, result: 'Clean' },
        { name: 'Editing files', input: {} },
        { name: 'Reviewing Button.tsx', input: {} },
        { name: 'mcp__github__fetch_status', input: {}, result: 'ok' },
      ])}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const label = 'Ran commands, editing files, reviewing Button.tsx, GitHub';
    const trigger = canvas.getByRole('button', { name: new RegExp(label) });
    await expect(trigger.querySelector('span[title]')).toHaveAttribute('title', label);
  },
};

/** Single calls identify the command without showing its arguments. */
export const ToolSequenceSingleCommand: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        { name: 'Bash', input: { command: 'pnpm test' }, result: 'Tests passed' },
      ])}
    />
  ),
};

export const ToolSequenceSingleFailure: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        { name: 'exec_command', input: { cmd: 'pnpm test' }, result: 'Test failed', isError: true },
      ])}
    />
  ),
};

/** Compact labels for single actions and category labels for repeated actions. */
export const CompactActivitySummaries: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <div className="max-w-xl space-y-2">
      {[
        [{ name: 'Read', input: { file_path: '/project/src/Button.tsx' }, result: 'content' }],
        [
          { name: 'Read', input: { file_path: '/project/src/Button.tsx' }, result: 'content' },
          { name: 'Read', input: { file_path: '/project/src/Input.tsx' }, result: 'content' },
        ],
        [{ name: 'exec_command', input: { cmd: '/usr/bin/python3 -c "print(42)"' }, result: '42' }],
        [
          {
            name: 'Bash',
            input: {
              command:
                'git -C "/tmp/a project" cherry-pick 5ca9a1b21e4b01e08661a790055276f6ef330c9a',
            },
            result: 'Applied commit',
          },
        ],
        [
          {
            name: 'Bash',
            input: { command: 'git -C /tmp/project diff HEAD --stat' },
            result: 'diff',
          },
          { name: 'Bash', input: { command: 'python3 /tmp/check.py' }, result: 'ok' },
        ],
      ].map((tools) => (
        <ToolSequenceGroup key={JSON.stringify(tools)} sequence={createToolSequence(tools)} />
      ))}
    </div>
  ),
};

const FAILED_COMMANDS = [
  { name: 'Bash', input: { command: 'pnpm typecheck' }, result: 'No errors' },
  {
    name: 'Bash',
    input: { command: 'pnpm test' },
    result: 'FAIL src/button.test.tsx\n  expected 2 to be 3',
    isError: true,
  },
  { name: 'Bash', input: { command: 'pnpm lint' }, result: 'No warnings' },
];

/** Failure counts and icons appear only after expanding the group. */
export const ToolSequenceGroupCommandsWithFailure: StoryObj<typeof ToolSequenceGroup> = {
  render: () => <ToolSequenceGroup sequence={createToolSequence(FAILED_COMMANDS)} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole('button', { name: /^Ran commands$/ });
    await expect(trigger.querySelector('span[title]')).toHaveAttribute('title', 'Ran commands');
    await expect(canvas.queryByTestId('tool-group-failures')).not.toBeInTheDocument();
    await expect(trigger.querySelector('svg')).not.toHaveAttribute('data-status-tone', 'danger');
    await userEvent.click(trigger);
    await expect(trigger).toHaveTextContent('Ran commands · 1 of 3 failed');
    await expect(trigger.querySelector('svg')).toHaveAttribute('data-status-tone', 'danger');
    const failedCall = canvas.getByRole('button', { name: /Failed pnpm test/ });
    await expect(failedCall).toBeVisible();
    await userEvent.click(failedCall);
    await expect(canvas.getByText(/expected 2 to be 3/)).toBeVisible();
    await userEvent.click(trigger);
    await expect(trigger).toHaveTextContent('Ran commands');
    await expect(canvas.queryByTestId('tool-group-failures')).not.toBeInTheDocument();
  },
};

export const ToolSequenceGroupCommandsWithFailureDark: StoryObj<typeof ToolSequenceGroup> = {
  ...ToolSequenceGroupCommandsWithFailure,
  globals: { theme: 'dark' },
};

/** A collapsed group keeps its running indicator when another call has failed. */
export const ToolSequenceGroupPendingWithFailure: StoryObj<typeof ToolSequenceGroup> = {
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        ...FAILED_COMMANDS.slice(0, 2),
        { name: 'Bash', input: { command: 'pnpm build' } },
      ])}
    />
  ),
};

/** On a phone a collapsed group keeps a quiet summary even with failures. */
export const ToolSequenceGroupMixedFailurePhone: StoryObj<typeof ToolSequenceGroup> = {
  globals: { viewport: { value: 'phone', isRotated: false } },
  render: () => (
    <ToolSequenceGroup
      sequence={createToolSequence([
        { name: 'Read', input: { file_path: '/project/src/Button.tsx' }, result: 'content' },
        {
          name: 'Edit',
          input: { file_path: '/project/src/Button.tsx', old_string: 'a', new_string: 'b' },
          result: 'String not found in file',
          isError: true,
        },
        ...FAILED_COMMANDS,
      ])}
    />
  ),
};
