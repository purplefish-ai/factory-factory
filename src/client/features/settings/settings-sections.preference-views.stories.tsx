import type { Meta, StoryObj } from '@storybook/react';
import { expect, fn, userEvent, within } from 'storybook/test';
import { StatusCallout } from '@/client/components/status-callout';
import type { ProviderOptions } from '@/client/data/user-settings-queries';
import { DEFAULT_COLOR_SCHEME, DEFAULT_FONT_SCALE } from '@/shared/appearance';
import { AppearanceSettingsView } from './appearance-settings-section';
import { ChatProviderDefaultsView } from './chat-provider-defaults-section';
import { NotificationSettingsView } from './notification-settings-section';
import {
  failedStoryQuery,
  loadedStoryQuery,
  loadingStoryQuery,
  settingsSectionsMeta,
} from './settings-sections.story-fixtures';

// Views of the appearance, notification and chat default sections, rendered from props alone.
const meta = { ...settingsSectionsMeta, title: 'Settings/SettingsSections' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const DEFAULT_APPEARANCE_SETTINGS = {
  appearanceColorScheme: DEFAULT_COLOR_SCHEME,
  appearanceBackgroundColor: null,
  appearanceForegroundColor: null,
  appearanceFontScale: DEFAULT_FONT_SCALE,
  appearanceFontSans: null,
  appearanceFontMono: null,
};

const CUSTOMIZED_APPEARANCE_SETTINGS = {
  appearanceColorScheme: 'high-contrast',
  appearanceBackgroundColor: '#000000',
  appearanceForegroundColor: '#ffff00',
  appearanceFontScale: 125,
  appearanceFontSans: '"Inter", ui-sans-serif, system-ui, sans-serif',
  appearanceFontMono: 'Fira Code',
};

const onAppearanceUpdate = fn();
const onThemeChange = fn();
const onResetAppearance = fn();

const appearanceViewProps = {
  theme: 'dark' as const,
  onThemeChange,
  schemeColors: { background: '#0a0a0a', foreground: '#fafafa' },
  isSaving: () => false,
  onUpdate: onAppearanceUpdate,
  onResetAll: onResetAppearance,
  resetCount: 0,
};

export const AppearanceView: Story = {
  beforeEach: () => {
    onAppearanceUpdate.mockClear();
    onThemeChange.mockClear();
  },
  render: () => (
    <AppearanceSettingsView
      {...appearanceViewProps}
      query={loadedStoryQuery(DEFAULT_APPEARANCE_SETTINGS)}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Reset appearance' })).toBeDisabled();
    await expect(canvas.getAllByText('From color scheme')).toHaveLength(2);
    const mode = canvas.getByLabelText('Mode');
    await expect(mode).toHaveTextContent('Dark');
    await userEvent.click(mode);
    await userEvent.click(await within(document.body).findByRole('option', { name: 'Light' }));
    await expect(onThemeChange).toHaveBeenCalledWith('light');
    await userEvent.click(await canvas.findByLabelText('Color scheme'));
    await userEvent.click(await within(document.body).findByRole('option', { name: 'Solarized' }));
    await expect(onAppearanceUpdate).toHaveBeenCalledWith({ appearanceColorScheme: 'solarized' });
  },
};

/** Every preference changed: color overrides, a larger scale and custom fonts. */
export const AppearanceViewCustomized: Story = {
  beforeEach: () => {
    onResetAppearance.mockClear();
  },
  render: () => (
    <AppearanceSettingsView
      {...appearanceViewProps}
      query={loadedStoryQuery(CUSTOMIZED_APPEARANCE_SETTINGS)}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Monospace font')).toHaveTextContent('Custom');
    await expect(canvas.getByRole('textbox', { name: 'Monospace font family' })).toHaveValue(
      'Fira Code'
    );
    await expect(canvas.getByText('125%')).toBeVisible();
    await expect(canvas.getByText('#ffff00')).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Reset appearance' }));
    await expect(onResetAppearance).toHaveBeenCalledOnce();
  },
};

/** Saving a custom font keeps its field editable, so it keeps focus; Save shows the write. */
export const AppearanceViewSavingFont: Story = {
  render: () => (
    <AppearanceSettingsView
      {...appearanceViewProps}
      query={loadedStoryQuery(CUSTOMIZED_APPEARANCE_SETTINGS)}
      isSaving={(field) => field === 'appearanceFontMono'}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('button', { name: 'Save monospace font' })).toBeDisabled();
    await expect(canvas.getByRole('textbox', { name: 'Monospace font family' })).toBeEnabled();
    await expect(canvas.getByLabelText('Saving')).toBeVisible();
  },
};

export const LoadingAppearanceView: Story = {
  render: () => <AppearanceSettingsView {...appearanceViewProps} query={loadingStoryQuery()} />,
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).queryByLabelText('Color scheme')).not.toBeInTheDocument();
  },
};

export const FailedAppearanceView: Story = {
  render: () => (
    <AppearanceSettingsView
      {...appearanceViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load appearance settings"
    );
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await expect(canvas.queryByRole('slider')).not.toBeInTheDocument();
  },
};

const onDesktopChange = fn();
const onNotificationUpdate = fn();

const notificationViewProps = {
  query: loadedStoryQuery({ playSoundOnComplete: true }),
  permission: 'default' as const,
  requesting: false,
  desktopEnabled: false,
  desktopError: null,
  onDesktopChange,
  isSaving: () => false,
  onUpdate: onNotificationUpdate,
};

export const NotificationsView: Story = {
  beforeEach: () => {
    onDesktopChange.mockClear();
    onNotificationUpdate.mockClear();
  },
  render: () => <NotificationSettingsView {...notificationViewProps} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('switch', { name: 'Desktop notifications' }));
    await expect(onDesktopChange).toHaveBeenCalledWith(true);
    await userEvent.click(canvas.getByRole('switch', { name: 'Play completion sound' }));
    await expect(onNotificationUpdate).toHaveBeenCalledWith({ playSoundOnComplete: false });
  },
};

/** The browser's permission prompt is open; the switch waits for the answer. */
export const NotificationsViewRequesting: Story = {
  render: () => <NotificationSettingsView {...notificationViewProps} requesting />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).toBeDisabled();
    await expect(canvas.getByText('Waiting for notification permission…')).toBeVisible();
  },
};

/** Opted in on this browser, but permission was reset: off until it is granted again. */
export const NotificationsViewOptedInWithoutPermission: Story = {
  render: () => <NotificationSettingsView {...notificationViewProps} desktopEnabled />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).not.toBeChecked();
    await expect(canvas.getByText(/^Off for this browser/)).toBeVisible();
  },
};

export const NotificationsViewDismissed: Story = {
  render: () => (
    <NotificationSettingsView
      {...notificationViewProps}
      desktopError="Notifications weren't enabled. Turn on notifications to try again."
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByRole('alert')).toHaveTextContent("Notifications weren't enabled.");
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).toBeEnabled();
  },
};

export const NotificationsViewSavingSound: Story = {
  render: () => (
    <NotificationSettingsView
      {...notificationViewProps}
      isSaving={(field) => field === 'playSoundOnComplete'}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Saving')).toBeVisible();
    await expect(canvas.getByRole('switch', { name: 'Play completion sound' })).toBeEnabled();
  },
};

export const FailedNotificationSettingsView: Story = {
  render: () => (
    <NotificationSettingsView
      {...notificationViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent(
      "Couldn't load notification settings"
    );
    await expect(canvas.getByRole('switch', { name: 'Desktop notifications' })).toBeEnabled();
    await expect(
      canvas.queryByRole('switch', { name: 'Play completion sound' })
    ).not.toBeInTheDocument();
  },
};

const CHAT_DEFAULTS = {
  defaultSessionProvider: 'CLAUDE',
  turnLimitMinutes: null,
  idleSessionSuspendMinutes: 30,
  defaultClaudeModel: 'sonnet',
  defaultCodexModel: 'default',
  defaultClaudeReasoningEffort: null,
  defaultCodexReasoningEffort: null,
  defaultWorkspacePermissions: 'STRICT',
  automationPermissions: 'RELAXED',
} as const;

const STORY_PROVIDER_OPTIONS: ProviderOptions = {
  CLAUDE: {
    source: 'cli',
    models: [
      { value: 'default', label: 'Default — Opus 4.8 (1M)' },
      { value: 'claude-fable-5[1m]', label: 'Fable 5' },
      { value: 'sonnet', label: 'Sonnet 5' },
    ],
    efforts: [{ value: 'medium', label: 'Medium' }],
  },
  CODEX: {
    source: 'fallback',
    models: [
      { value: 'default', label: 'Default' },
      { value: 'gpt-test', label: 'Test Codex Model' },
    ],
    efforts: [{ value: 'medium', label: 'Medium' }],
  },
};

const onChatDefaultsUpdate = fn();

const chatDefaultsViewProps = {
  query: loadedStoryQuery(CHAT_DEFAULTS),
  providerOptions: STORY_PROVIDER_OPTIONS,
  providerWarning: null,
  isSaving: () => false,
  onUpdate: onChatDefaultsUpdate,
};

export const ChatDefaultsView: Story = {
  beforeEach: () => {
    onChatDefaultsUpdate.mockClear();
  },
  render: () => <ChatProviderDefaultsView {...chatDefaultsViewProps} />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Default Claude model')).toHaveTextContent('Sonnet 5');
    await userEvent.click(canvas.getByLabelText('Turn limit'));
    await userEvent.click(await within(document.body).findByRole('option', { name: '4 hours' }));
    await expect(onChatDefaultsUpdate).toHaveBeenCalledWith({ turnLimitMinutes: 240 });
  },
};

/** The container passes the chosen provider's CLI warning into the view's slot. */
export const ChatDefaultsViewProviderWarning: Story = {
  render: () => (
    <ChatProviderDefaultsView
      {...chatDefaultsViewProps}
      query={loadedStoryQuery({ ...CHAT_DEFAULTS, defaultSessionProvider: 'CODEX' })}
      providerWarning={
        <StatusCallout tone="warning" title="Codex is not authenticated">
          Open the setup terminal in Settings and choose Sign in to Codex.
        </StatusCallout>
      }
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Default chat provider')).toHaveTextContent('Codex');
    await expect(canvas.getByText('Codex is not authenticated')).toBeVisible();
  },
};

/** Before the catalog loads, saved models show their raw values. */
export const ChatDefaultsViewCatalogLoading: Story = {
  render: () => (
    <ChatProviderDefaultsView
      {...chatDefaultsViewProps}
      query={loadedStoryQuery({
        ...CHAT_DEFAULTS,
        defaultClaudeModel: 'claude-sonnet-4-5-20250929',
      })}
      providerOptions={undefined}
    />
  ),
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByLabelText('Default Claude model')).toHaveTextContent(
      'claude-sonnet-4-5-20250929'
    );
  },
};

export const ChatDefaultsViewSaving: Story = {
  render: () => (
    <ChatProviderDefaultsView
      {...chatDefaultsViewProps}
      isSaving={(field) => field === 'turnLimitMinutes'}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByLabelText('Saving')).toBeVisible();
    await expect(canvas.getByLabelText('Turn limit')).toBeEnabled();
  },
};

export const LoadingChatDefaultsView: Story = {
  render: () => <ChatProviderDefaultsView {...chatDefaultsViewProps} query={loadingStoryQuery()} />,
  play: async ({ canvasElement }) => {
    await expect(
      within(canvasElement).queryByLabelText('Default chat provider')
    ).not.toBeInTheDocument();
  },
};

export const FailedChatDefaultsView: Story = {
  render: () => (
    <ChatProviderDefaultsView
      {...chatDefaultsViewProps}
      query={failedStoryQuery('Request rejected: userSettings.get')}
    />
  ),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(await canvas.findByRole('alert')).toHaveTextContent("Couldn't load chat defaults");
    await expect(canvas.getByRole('button', { name: 'Retry' })).toBeEnabled();
    await expect(canvas.queryByRole('combobox')).not.toBeInTheDocument();
  },
};
