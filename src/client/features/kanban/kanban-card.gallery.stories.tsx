import type { Meta, StoryObj } from '@storybook/react';
import type { ComponentProps } from 'react';
import { fn } from 'storybook/test';
import { KanbanCard } from './kanban-card';
import * as cards from './kanban-card.stories';

type CardArgs = ComponentProps<typeof KanbanCard>;

/**
 * Every kind of card at the narrowest board column's width (a 280px column
 * less its padding), for reviewing the card's design as a whole.
 */
const GALLERY: Array<[string, Partial<CardArgs>]> = [
  ['Answer available', cards.AnswerAvailable.args],
  ['Needs a reply', cards.AttentionWithPRAndBranch.args],
  ['Decision after a turn', cards.DecisionAfterTurn.args],
  ['Working', cards.Working.args],
  ['Summary', cards.ConversationSummary.args],
  ['Issue and CI running', cards.IssueAndPRWithCIRunning.args],
  ['Changes requested', cards.ChangesRequested.args],
  ['Approved', cards.Approved.args],
  ['Merged', cards.Merged.args],
  ['Merged, dev server up', cards.MergedWithBackgroundProcesses.args],
  ['Several PRs', cards.MixedPullRequests.args],
  ['Setup failed', cards.SetupFailed.args],
  ['Setting up', cards.Provisioning.args],
  ['Automation', cards.AgentWorkspace.args],
  ['Unread inbox', cards.UnreadInbox.args],
  ['Archive incomplete', cards.ArchiveIncompleteCanArchiveAgain.args],
  ['Archived', cards.Archived.args],
];

const meta = {
  title: 'Board/KanbanCard Gallery',
  component: KanbanCard,
  parameters: { layout: 'padded', trpc: cards.DecisionAfterTurn.parameters?.trpc },
} satisfies Meta<typeof KanbanCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Gallery: Story = {
  args: cards.Merged.args as CardArgs,
  render: () => (
    <div className="grid grid-cols-[repeat(auto-fill,256px)] items-start gap-4">
      {GALLERY.map(([label, args]) => (
        <figure key={label} className="space-y-1">
          <figcaption className="text-2xs text-muted-foreground">{label}</figcaption>
          <KanbanCard onArchive={fn()} onToggleRatcheting={fn()} {...(args as CardArgs)} />
        </figure>
      ))}
    </div>
  ),
};
