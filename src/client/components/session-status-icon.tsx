import { RobotIcon } from '@phosphor-icons/react/dist/csr/Robot';
import type { SessionTabRuntimeInfo } from '@/client/lib/session-tab-runtime';
import { WORKING_MOTION_CLASS } from '@/client/lib/status-tones';
import { cn } from '@/lib/utils';
import { StatusIcon } from './status-indicators';

interface SessionStatusIconProps {
  /** From `deriveSessionTabRuntime`, the one session status → icon and color map. */
  status: SessionTabRuntimeInfo;
  /** Agent (periodic-task) sessions show a robot beside a smaller status glyph. */
  isAgent?: boolean;
}

/** A workspace session tab's status glyph. */
export function SessionStatusIcon({ status, isAgent = false }: SessionStatusIconProps) {
  const { icon: Icon, color, label, pulse, spin } = status;
  const motion = cn(
    // Only live work pulses, so it takes the working tone's sweep.
    pulse && WORKING_MOTION_CLASS,
    spin && 'animate-spin motion-reduce:animate-none'
  );
  const continuing = status.awaitingInput && status.isRunning;
  if (isAgent || continuing) {
    // The async question label already announces "still working" while the waveform is visible.
    return (
      <span
        role="img"
        aria-label={isAgent ? `Agent: ${label}` : label}
        className={cn('inline-flex shrink-0 items-center gap-0.5', color)}
      >
        {isAgent && <RobotIcon aria-hidden="true" className="size-3.5 shrink-0" />}
        <Icon
          aria-hidden="true"
          className={cn('shrink-0', isAgent ? 'size-2.5' : 'size-3.5', motion)}
        />
        {continuing && <StatusIcon tone="working" className="size-3" />}
      </span>
    );
  }
  return <Icon role="img" aria-label={label} className={cn('size-3.5 shrink-0', color, motion)} />;
}
