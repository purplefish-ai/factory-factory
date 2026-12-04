import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { trpc } from '@/client/data/trpc';
import { useUserSettings } from '@/client/data/user-settings-queries';
import { fetchWorkspaceDetail } from '@/client/data/workspace-queries';
import { runInBackground } from '@/client/lib/background-task';
import {
  readBrowserNotificationsEnabled,
  readNotificationPermission,
} from '@/client/lib/browser-notifications';
import { getProjectSectionPath } from '@/client/lib/project-navigation';
import { playSound } from '@/client/lib/sound';
import { voiceModeEvents } from '@/client/lib/voice-mode-events';
import { workspaceAttentionEvents } from '@/client/lib/workspace-attention-events';
import { claimWorkspaceCompletion } from '@/client/lib/workspace-notification-claim';
import {
  type WorkspaceNotificationRequest as NotificationRequest,
  workspaceNotificationEvents,
} from '@/client/lib/workspace-notification-events';

function rememberCompletion(seen: Set<string>, request: NotificationRequest): boolean {
  const identity = JSON.stringify([request.workspaceId, request.finishedAt]);
  if (seen.has(identity)) {
    return false;
  }
  seen.add(identity);
  if (seen.size > 1000) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) {
      seen.delete(oldest);
    }
  }
  return true;
}

function showDesktopNotification(request: NotificationRequest, onOpen: () => Promise<void>): void {
  if (!readBrowserNotificationsEnabled() || readNotificationPermission() !== 'granted') {
    return;
  }
  try {
    const notification = new Notification(`Workspace ready: ${request.workspaceName}`, {
      body:
        request.sessionCount === 1
          ? 'Agent finished and is ready for your attention.'
          : `All ${request.sessionCount} agents finished and are ready for your attention.`,
      icon: `${import.meta.env.BASE_URL}favicon.svg`,
      tag: `workspace-complete-${request.workspaceId}`,
      requireInteraction: false,
    });
    notification.onclick = () => {
      // Keep focus inside the OS/browser click gesture, ahead of network reads.
      notification.close();
      window.focus();
      runInBackground(onOpen(), "Couldn't open the workspace.");
    };
  } catch {
    toast.error("Couldn't show the workspace notification.");
  }
}

/** Workspace completion sound, attention and explicitly enabled desktop alerts. */
export function WorkspaceNotificationManager() {
  const { data: settings, isSuccess } = useUserSettings();
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const voiceModeActiveRef = useRef(false);
  const soundEnabledRef = useRef(false);
  useEffect(() => {
    soundEnabledRef.current = isSuccess && (settings?.playSoundOnComplete ?? true);
  }, [isSuccess, settings?.playSoundOnComplete]);
  // Bound remembered completion identities while suppressing replay duplicates.
  const completedRef = useRef(new Set<string>());

  useEffect(
    () =>
      voiceModeEvents.subscribe(({ active }) => {
        voiceModeActiveRef.current = active;
      }),
    []
  );

  useEffect(() => {
    let active = true;
    const openWorkspace = async (workspaceId: string) => {
      const workspace = await fetchWorkspaceDetail(queryClient, utils.client, workspaceId);
      const project = await utils.project.getById.fetch({ id: workspace.projectId });
      if (!project) {
        throw new Error('The workspace project is no longer available.');
      }
      await navigate(
        `${getProjectSectionPath(project.slug, 'workspaces')}/${encodeURIComponent(workspace.id)}`
      );
    };
    const deliverCompletion = async (request: NotificationRequest) => {
      const canChime = () => soundEnabledRef.current && !voiceModeActiveRef.current;
      const desktopEnabled =
        readBrowserNotificationsEnabled() && readNotificationPermission() === 'granted';
      if (!(canChime() || desktopEnabled)) {
        return;
      }
      if (!((await claimWorkspaceCompletion(request, () => active)) && active)) {
        return;
      }
      if (canChime()) {
        playSound('sounds/workspace-complete.mp3', { volume: 0.5 });
      }
      showDesktopNotification(request, () => openWorkspace(request.workspaceId));
    };
    const unsubscribe = workspaceNotificationEvents.subscribe((request) => {
      if (!rememberCompletion(completedRef.current, request)) {
        return;
      }
      workspaceAttentionEvents.dispatch({ workspaceId: request.workspaceId });
      runInBackground(deliverCompletion(request), "Couldn't deliver the workspace notification.");
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [utils, queryClient, navigate]);
  return null;
}
