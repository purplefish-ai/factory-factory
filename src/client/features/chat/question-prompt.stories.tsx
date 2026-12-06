import type { Meta, StoryObj } from '@storybook/react';
import { useState } from 'react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { Textarea } from '@/components/ui/textarea';
import { createUserQuestion } from '@/lib/claude.fixture';
import { QuestionPrompt } from './question-prompt';

const meta = {
  title: 'Chat/Prompts/QuestionPrompt',
  component: QuestionPrompt,
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'Pick an option, enter a custom response, or add a note when the question supports it.',
      },
    },
  },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="max-w-2xl border rounded-lg overflow-hidden">
        <div className="p-4 bg-background min-h-[100px]">
          <p className="text-sm text-muted-foreground">Chat messages would appear above...</p>
        </div>
        <Story />
      </div>
    ),
  ],
  argTypes: {
    question: {
      control: 'object',
      description: 'The user question request to display, or null to hide the prompt',
    },
    onAnswer: {
      action: 'onAnswer',
      description: 'Callback when user submits their answers',
    },
  },
  args: {
    onAnswer: fn(),
  },
} satisfies Meta<typeof QuestionPrompt>;

export default meta;
type Story = StoryObj<typeof meta>;

export const SingleQuestion: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'What type of component would you like to create?',
        options: [
          {
            label: 'Functional Component',
            description: 'Modern React function component with hooks',
          },
          {
            label: 'Class Component',
            description: 'Traditional React class-based component',
          },
        ],
      },
    ]),
  },
};

export const SingleQuestionMultiSelect: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'Which features would you like to include?',
        multiSelect: true,
        options: [
          {
            label: 'TypeScript',
            description: 'Add TypeScript type definitions',
          },
          {
            label: 'Testing',
            description: 'Include unit test file',
          },
          {
            label: 'Storybook',
            description: 'Add Storybook story file',
          },
          {
            label: 'CSS Modules',
            description: 'Use CSS modules for styling',
          },
        ],
      },
    ]),
  },
};

export const MultipleQuestions: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'What type of component would you like to create?',
        options: [
          {
            label: 'Functional Component',
            description: 'Modern React function component with hooks',
          },
          {
            label: 'Class Component',
            description: 'Traditional React class-based component',
          },
        ],
      },
      {
        question: 'Where should the component be placed?',
        options: [
          {
            label: 'src/components',
            description: 'Main components directory',
          },
          {
            label: 'src/components/ui',
            description: 'UI primitives directory',
          },
          {
            label: 'src/components/shared',
            description: 'Shared components directory',
          },
        ],
      },
    ]),
  },
};

export const QuestionsWithHeaders: Story = {
  args: {
    question: createUserQuestion([
      {
        header: 'Component Configuration',
        question: 'Select the component type:',
        options: [
          {
            label: 'Server Component',
            description: 'React Server Component (RSC)',
          },
          {
            label: 'Client Component',
            description: "Client-side component with 'use client' directive",
          },
        ],
      },
      {
        header: 'Styling Options',
        question: 'Choose a styling approach:',
        options: [
          {
            label: 'Tailwind CSS',
            description: 'Utility-first CSS framework',
          },
          {
            label: 'CSS Modules',
            description: 'Scoped CSS with module imports',
          },
          {
            label: 'Styled Components',
            description: 'CSS-in-JS with styled-components',
          },
        ],
      },
    ]),
  },
};

export const ManyOptions: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'How should the API endpoint be structured?',
        options: [
          {
            label: 'tRPC',
            description: 'End-to-end typesafe procedures for TypeScript clients',
          },
          {
            label: 'GraphQL',
            description: 'Single endpoint with flexible queries',
          },
          {
            label: 'JSON-RPC',
            description: 'Procedure-style messaging over HTTP',
          },
          {
            label: 'Server Actions',
            description: 'Next.js 14+ server actions for form submissions',
          },
        ],
      },
    ]),
  },
};

export const NoQuestion: Story = {
  args: {
    question: null,
  },
  parameters: {
    docs: {
      description: {
        story: 'When question is null, the prompt is hidden and nothing is rendered.',
      },
    },
  },
};

export const OptionalNote: Story = {
  args: {
    question: createUserQuestion([
      { question: 'Additional answer or note', options: [], optional: true },
    ]),
  },
};

export const ChoiceWithCompanionNote: Story = {
  globals: { viewport: { value: 'phone', isRotated: false } },
  args: {
    question: createUserQuestion([
      {
        id: 'detail_view',
        header: 'CPU and memory',
        question: 'What should the CPU and memory detail view show?',
        options: [
          {
            label: 'Top processes, whole machine',
            description: 'Show which processes are using the most resources.',
          },
          { label: 'Factory Factory only', description: '' },
          { label: 'None of the above', description: '' },
        ],
        allowOther: false,
      },
      {
        id: 'detail_view_note',
        question: 'Additional answer or note',
        optional: true,
        options: [],
        companionNote: { questionId: 'detail_view', revealOnValue: 'None of the above' },
      },
    ]),
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.queryByRole('textbox')).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('radio', { name: 'None of the above' }));
    const note = canvas.getByRole('textbox', { name: 'Additional answer or note (optional)' });
    await userEvent.type(note, 'List CPU and memory side by side.');
    await userEvent.click(canvas.getByRole('button', { name: 'Submit' }));
    await expect(args.onAnswer).toHaveBeenCalledWith(args.question?.requestId, {
      detail_view: 'None of the above',
      detail_view_note: 'List CPU and memory side by side.',
    });
  },
};

export const StrictChoice: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'Choose the configured region',
        options: [
          { label: 'US', description: 'United States' },
          { label: 'EU', description: 'Europe' },
        ],
        allowOther: false,
      },
    ]),
  },
};

export const NumericInput: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'How many workers should run?',
        options: [],
        validation: { type: 'integer', minimum: 1, maximum: 5 },
      },
    ]),
  },
};

export const OptionalProgress: Story = {
  args: {
    question: createUserQuestion([
      { question: 'Additional note', options: [], optional: true },
      {
        question: 'Choose a value',
        options: [
          {
            label: 'Empty value',
            value: '__blank_choice__',
            description: 'Example transport value: __blank_choice__',
          },
          { label: 'Default', description: 'Use the default setting' },
        ],
        allowOther: false,
      },
    ]),
  },
};

export const ConstrainedForm: Story = {
  parameters: {
    docs: {
      description: {
        story:
          'Claude and Codex share provider-neutral form labels. Required selections disable Submit while empty. Count validation appears after selecting an option.',
      },
    },
  },
  args: {
    question: createUserQuestion([
      {
        question: 'Contact email',
        options: [],
        validation: { type: 'string', format: 'email', maxLength: 80 },
      },
      {
        question: 'Choose two environments',
        options: ['Development', 'Staging', 'Production'].map((label) => ({
          label,
          description: '',
        })),
        multiSelect: true,
        allowOther: false,
        validation: { type: 'array', minItems: 2, maxItems: 2 },
      },
    ]),
  },
};

export const LiteralOtherValue: Story = {
  args: {
    question: createUserQuestion([
      {
        question: 'Choose a literal value or type a response',
        options: [
          {
            label: 'Literal __other__ value',
            value: '__other__',
            description:
              'Submits the provider value without selecting the free-form Other response.',
          },
        ],
      },
    ]),
  },
};

export const DeclineAnswer: Story = {
  args: {
    question: {
      ...createUserQuestion([
        {
          question: 'Should the proposed change go ahead?',
          options: [
            { label: 'Decline', description: 'Keep the current behavior' },
            { label: 'Proceed', description: 'Apply the proposed change' },
          ],
        },
      ]),
      acpOptions: [
        { optionId: 'accept', kind: 'allow_once', name: 'Submit' },
        { optionId: 'decline', kind: 'reject_once', name: 'Decline' },
      ],
    },
  },
};

export const SingleQuestionDark: typeof SingleQuestion = {
  ...SingleQuestion,
  globals: { theme: 'dark' },
};

/** Shows the question once the user starts typing, as when it arrives mid-message. */
function ComposerFocusHarness({ question, onAnswer }: React.ComponentProps<typeof QuestionPrompt>) {
  const [questionVisible, setQuestionVisible] = useState(false);
  return (
    <>
      <QuestionPrompt question={questionVisible ? question : null} onAnswer={onAnswer} />
      <div className="border-t p-3">
        <Textarea
          aria-label="Message composer"
          placeholder="Type a message…"
          onChange={() => setQuestionVisible(true)}
        />
      </div>
    </>
  );
}

export const ArrivesWhileTyping: Story = {
  render: (args) => <ComposerFocusHarness {...args} />,
  args: {
    question: createUserQuestion([
      {
        question: 'Which package manager should I use?',
        options: [
          { label: 'pnpm', description: 'Matches the lockfile' },
          { label: 'npm', description: 'Default Node package manager' },
        ],
      },
    ]),
  },
  parameters: {
    docs: {
      description: {
        story:
          'A question that arrives while the composer has focus leaves focus there instead of moving it to the first option.',
      },
    },
  },
  play: async ({ args, canvasElement }) => {
    const canvas = within(canvasElement);
    const composer = canvas.getByRole('textbox', { name: 'Message composer' });
    await userEvent.click(composer);
    await userEvent.type(composer, 'Use');
    await canvas.findByText('Which package manager should I use?');
    await new Promise((resolve) => setTimeout(resolve, 250));
    await expect(composer).toHaveFocus();
    await userEvent.keyboard(' pnpm ');
    await expect(composer).toHaveFocus();
    await expect(args.onAnswer).not.toHaveBeenCalled();
  },
};
