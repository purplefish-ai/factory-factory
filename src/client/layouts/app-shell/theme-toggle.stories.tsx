import type { Meta, StoryObj } from '@storybook/react';
import { ThemeProvider } from '@/client/components/theme-provider';
import { ThemeToggle } from './theme-toggle';

// Toggling here must not change the theme other stories start from.
const STORY_THEME_KEY = 'storybook-theme-toggle';

const meta = {
  title: 'Shared/ThemeToggle',
  component: ThemeToggle,
  parameters: {
    layout: 'centered',
  },
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <ThemeProvider defaultTheme="system" storageKey={STORY_THEME_KEY}>
        <div className="p-4">
          <Story />
        </div>
      </ThemeProvider>
    ),
  ],
} satisfies Meta<typeof ThemeToggle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithLabel: Story = {
  decorators: [
    (Story) => (
      <ThemeProvider defaultTheme="system" storageKey={STORY_THEME_KEY}>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Theme:</span>
          <Story />
        </div>
      </ThemeProvider>
    ),
  ],
};
