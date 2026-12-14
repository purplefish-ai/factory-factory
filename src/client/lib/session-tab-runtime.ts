import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle';
import { CircleIcon } from '@phosphor-icons/react/dist/csr/Circle';
import { ProhibitIcon } from '@phosphor-icons/react/dist/csr/Prohibit';
import { PulseIcon } from '@phosphor-icons/react/dist/csr/Pulse';
import { SpinnerGapIcon } from '@phosphor-icons/react/dist/csr/SpinnerGap';
import { XCircleIcon } from '@phosphor-icons/react/dist/csr/XCircle';
import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { getStatusToneStyle } from '@/client/lib/status-tones';
import { questionStatus } from '@/client/lib/workspace-attention';
import type { SessionStatus as DbSessionStatus } from '@/shared/core';
import {
  getSessionSummaryErrorMessage,
  type SessionSummary,
  sessionUiStatusKindFromSummary,
} from '@/shared/session-runtime';

export type WorkspaceSessionRuntimeSummary = SessionSummary;

export interface SessionTabRuntimeInfo {
  color: string;
  pulse: boolean;
  spin: boolean;
  label: string;
  description: string;
  icon: Icon;
  isRunning: boolean;
  /** Blocked on a permission request, question or plan approval. */
  awaitingInput?: boolean;
}

const IDLE_STATUS: SessionTabRuntimeInfo = {
  color: 'text-muted-foreground',
  pulse: false,
  spin: false,
  label: 'Idle',
  description: 'Ready for input',
  icon: CircleIcon,
  isRunning: false,
};

function getFallbackStatusInfo(persistedStatus?: DbSessionStatus): SessionTabRuntimeInfo {
  if (persistedStatus === 'RUNNING') {
    return {
      color: getStatusToneStyle('working').text,
      pulse: true,
      spin: false,
      label: 'Running',
      description: 'Processing your request',
      icon: PulseIcon,
      isRunning: true,
    };
  }

  if (persistedStatus === 'PAUSED') {
    return {
      color: 'text-muted-foreground',
      pulse: false,
      spin: false,
      label: 'Paused',
      description: 'Session paused',
      icon: ProhibitIcon,
      isRunning: false,
    };
  }

  if (persistedStatus === 'COMPLETED') {
    return {
      color: 'text-success',
      pulse: false,
      spin: false,
      label: 'Completed',
      description: 'Session finished',
      icon: CheckCircleIcon,
      isRunning: false,
    };
  }

  if (persistedStatus === 'FAILED') {
    return {
      color: 'text-destructive',
      pulse: false,
      spin: false,
      label: 'Failed',
      description: 'Session failed',
      icon: XCircleIcon,
      isRunning: false,
    };
  }

  return IDLE_STATUS;
}

export function deriveSessionTabRuntime(
  summary?: WorkspaceSessionRuntimeSummary,
  persistedStatus?: DbSessionStatus
): SessionTabRuntimeInfo {
  if (!summary) {
    return getFallbackStatusInfo(persistedStatus);
  }

  switch (sessionUiStatusKindFromSummary(summary)) {
    case 'loading':
      return {
        color: 'text-muted-foreground',
        pulse: false,
        spin: true,
        label: 'Loading',
        description: 'Loading session…',
        icon: SpinnerGapIcon,
        isRunning: false,
      };

    case 'starting':
      return {
        color: 'text-muted-foreground',
        pulse: false,
        spin: true,
        label: 'Starting',
        description: 'Launching agent…',
        icon: SpinnerGapIcon,
        isRunning: false,
      };

    case 'stopping':
      return {
        color: getStatusToneStyle('working').text,
        pulse: false,
        spin: true,
        label: 'Stopping',
        description: 'Finishing current request…',
        icon: SpinnerGapIcon,
        isRunning: false,
      };

    case 'error':
      return {
        color: 'text-destructive',
        pulse: false,
        spin: false,
        label: 'Error',
        description: getSessionSummaryErrorMessage(summary) ?? 'Session entered an error state',
        icon: XCircleIcon,
        isRunning: false,
      };

    case 'unexpected-exit':
      return {
        color: 'text-destructive',
        pulse: false,
        spin: false,
        label: 'Error',
        description:
          getSessionSummaryErrorMessage(summary) ??
          `Exited unexpectedly${summary.lastExit?.code != null ? ` (code ${summary.lastExit.code})` : ''}`,
        icon: XCircleIcon,
        isRunning: false,
      };

    case 'stopped':
      return {
        color: 'text-muted-foreground',
        pulse: false,
        spin: false,
        label: 'Stopped',
        description: 'Send a message to start',
        icon: ProhibitIcon,
        isRunning: false,
      };

    case 'awaiting-input': {
      // The derivation only returns awaiting-input when a type is present.
      const question = questionStatus(summary);
      const request = getPendingRequestPresentation(
        summary.pendingRequestType ?? 'permission_request'
      );
      return {
        color: getStatusToneStyle('attention').text,
        pulse: false,
        spin: false,
        label: question?.label ?? request.label,
        description: request.description,
        icon: request.icon,
        isRunning: question?.continuing ?? false,
        awaitingInput: true,
      };
    }

    case 'working':
      return {
        color: getStatusToneStyle('working').text,
        pulse: true,
        spin: false,
        label: 'Running',
        description: 'Processing your request',
        icon: PulseIcon,
        isRunning: true,
      };

    // No default: the declared return type makes this switch exhaustive, so
    // adding a SessionUiStatusKind fails to compile until it is handled here.
    case 'idle':
      return IDLE_STATUS;
  }
}
