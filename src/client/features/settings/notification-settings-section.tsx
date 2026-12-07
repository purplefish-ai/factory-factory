import { useEffect, useState } from 'react';
import { FieldError } from '@/client/components/field-error';
import { QueryState, type QueryStateQuery } from '@/client/components/query-state';
import { SettingRow, SettingsSection } from '@/client/components/settings-section';
import {
  type UserSettings,
  type UserSettingsPatch,
  useUpdateUserSettings,
  useUserSettings,
} from '@/client/data/user-settings-queries';
import { usePersistedState } from '@/client/hooks/use-persisted-state';
import {
  BROWSER_NOTIFICATIONS_KEY,
  BrowserNotificationsEnabledSchema,
  readNotificationPermission,
  writeBrowserNotificationsEnabled,
} from '@/client/lib/browser-notifications';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

type NotificationPermissionState = ReturnType<typeof readNotificationPermission>;

function notificationDescription(
  permission: NotificationPermissionState,
  requesting: boolean,
  enabled: boolean
): string {
  if (permission === 'unsupported') {
    return "This browser doesn't support desktop notifications.";
  }
  if (permission === 'denied') {
    return 'Notifications are blocked. Allow them in your browser settings, then return here.';
  }
  if (requesting) {
    return 'Waiting for notification permission…';
  }
  if (enabled && permission === 'granted') {
    return 'On for this browser. Select a notification to open its workspace.';
  }
  return 'Off for this browser. Turn on to receive workspace completion notifications.';
}

interface NotificationSettingsViewProps {
  query: QueryStateQuery<Pick<UserSettings, 'playSoundOnComplete'>>;
  /** This browser's notification permission. */
  permission: NotificationPermissionState;
  /** True while the browser's permission prompt is open. */
  requesting: boolean;
  /** This browser's saved opt-in; the switch shows on only once permission is also granted. */
  desktopEnabled: boolean;
  desktopError: string | null;
  /** Called from the switch's gesture, so a permission prompt can open synchronously. */
  onDesktopChange: (enabled: boolean) => void;
  isSaving: (field: keyof UserSettingsPatch) => boolean;
  onUpdate: (patch: UserSettingsPatch) => void;
}

export function NotificationSettingsView({
  query,
  permission,
  requesting,
  desktopEnabled,
  desktopError,
  onDesktopChange,
  isSaving,
  onUpdate,
}: NotificationSettingsViewProps) {
  const description = notificationDescription(permission, requesting, desktopEnabled);

  return (
    <SettingsSection
      title="Notifications"
      description="Choose how to hear about workspace completions."
    >
      <SettingRow
        label="Desktop notifications"
        htmlFor="desktop-notifications-toggle"
        description={<span role="status">{description}</span>}
        descriptionId="desktop-notifications-description"
        message={desktopError ? <FieldError>{desktopError}</FieldError> : null}
      >
        <Switch
          id="desktop-notifications-toggle"
          aria-describedby="desktop-notifications-description"
          checked={desktopEnabled && permission === 'granted'}
          onCheckedChange={onDesktopChange}
          disabled={requesting || permission === 'unsupported' || permission === 'denied'}
        />
      </SettingRow>
      <QueryState
        query={query}
        errorTitle="Couldn't load notification settings"
        loading={<Skeleton className="h-10 w-full" />}
      >
        {(settings) => (
          <SettingRow
            label="Play completion sound"
            htmlFor="sound-toggle"
            description="Play a sound when a workspace finishes."
            descriptionId="sound-toggle-description"
            saving={isSaving('playSoundOnComplete')}
          >
            <Switch
              id="sound-toggle"
              aria-describedby="sound-toggle-description"
              checked={settings.playSoundOnComplete}
              onCheckedChange={(checked) => onUpdate({ playSoundOnComplete: checked })}
            />
          </SettingRow>
        )}
      </QueryState>
    </SettingsSection>
  );
}

export function NotificationSettingsSection() {
  const settingsQuery = useUserSettings();
  const updateSettings = useUpdateUserSettings();
  const [enabled] = usePersistedState(
    BROWSER_NOTIFICATIONS_KEY,
    BrowserNotificationsEnabledSchema,
    false,
    { crossTab: true }
  );
  const [permission, setPermission] = useState(readNotificationPermission);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const refresh = () => setPermission(readNotificationPermission());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const enableDesktop = async () => {
    setError(null);
    if (permission === 'unsupported' || permission === 'denied') {
      return;
    }
    setRequesting(true);
    try {
      // Invoke before any await: permission prompts require the user's gesture.
      const result = permission === 'granted' ? 'granted' : await Notification.requestPermission();
      setPermission(result);
      if (result === 'granted') {
        writeBrowserNotificationsEnabled(true);
      } else if (result === 'default') {
        setError("Notifications weren't enabled. Turn on notifications to try again.");
      }
    } catch {
      setError("Couldn't enable notifications. Try again.");
    } finally {
      setRequesting(false);
    }
  };
  const toggleDesktop = (checked: boolean) => {
    if (checked) {
      void enableDesktop();
      return;
    }
    setError(null);
    try {
      writeBrowserNotificationsEnabled(false);
    } catch {
      setError("Couldn't turn off notifications. Try again.");
    }
  };

  return (
    <NotificationSettingsView
      query={settingsQuery}
      permission={permission}
      requesting={requesting}
      desktopEnabled={enabled}
      desktopError={error}
      onDesktopChange={toggleDesktop}
      isSaving={updateSettings.isSaving}
      onUpdate={(patch) => updateSettings.mutate(patch)}
    />
  );
}
