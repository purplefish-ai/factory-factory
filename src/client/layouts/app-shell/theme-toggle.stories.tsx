import type { Meta, StoryObj } from '@storybook/react';
import { expect, waitFor, within } from 'storybook/test';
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
    (Story, { parameters }) => (
      <ThemeProvider
        defaultTheme="system"
        storageKey={STORY_THEME_KEY}
        forcedTheme={parameters.darkMode === true ? 'dark' : undefined}
      >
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

/** The toggle is usable at once and shows the moon in dark mode. */
export const DarkMode: Story = {
  // The toolbar global sets `.dark` before the provider mounts, as index.html does in the app.
  globals: { theme: 'dark' },
  parameters: { darkMode: true },
  play: async ({ canvasElement }) => {
    const trigger = within(canvasElement).getByRole('button', { name: 'Toggle theme' });
    await expect(trigger).toBeEnabled();
    const [sun, moon] = Array.from(trigger.querySelectorAll('svg'));
    await waitFor(() => expect(sun?.getBoundingClientRect().width).toBe(0));
    await expect(moon?.getBoundingClientRect().width).toBeGreaterThan(0);
  },
};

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
