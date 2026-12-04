import { MicrophoneIcon } from '@phosphor-icons/react/dist/csr/Microphone';
import { MicrophoneSlashIcon } from '@phosphor-icons/react/dist/csr/MicrophoneSlash';
import { memo } from 'react';
import { StatusDot } from '@/client/components/status-indicators';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { type UseVoiceModeOptions, useVoiceMode } from './use-voice-mode';
import { VOICE_PHASE_LABELS, VOICE_PHASE_TONES, type VoicePhase } from './voice-mode-state';

export interface VoiceModeToggleProps {
  sessionId: string | null;
  /** Called with the final transcript of each spoken utterance. */
  onFinalTranscript: (text: string, options?: { voiceMode?: boolean }) => void;
  /** Whether the agent turn is currently running — gates "please stop" detection. */
  running?: boolean;
  disabled?: boolean;
}

/** Small dot + text next to the button clarifying what voice mode is currently doing. */
function VoiceStatusBadge({ phase }: { phase: VoicePhase }) {
  if (phase === 'off') {
    return null;
  }
  return (
    <output className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <StatusDot tone={VOICE_PHASE_TONES[phase]} pulse={phase !== 'listening'} size="xs" />
      {VOICE_PHASE_LABELS[phase]}
    </output>
  );
}

/**
 * Voice mode control: toggling it on starts mic capture and TTS playback
 * (`useVoiceMode`). Renders nothing unless an admin has enabled voice mode and
 * configured a Deepgram API key (src/backend/trpc/voice.trpc.ts).
 *
 * The control is keyed by session and mounted only while voice mode is
 * available, so switching or closing the session, or an admin disabling voice
 * mode or removing its key while a workspace is open, unmounts it and stops an
 * active mic and /voice connection that would otherwise have no visible
 * control.
 */
export const VoiceModeToggle = memo(function VoiceModeToggle(props: VoiceModeToggleProps) {
  const { data: config } = trpc.voice.getConfig.useQuery();
  if (!(config?.enabled && config.hasApiKey)) {
    return null;
  }
  return (
    <VoiceModeControl
      key={props.sessionId ?? 'no-session'}
      {...props}
      utteranceEndMs={config.utteranceEndMs}
      bargeInSustainedMs={config.bargeInSustainedMs}
    />
  );
});

function VoiceModeControl({ disabled, ...options }: UseVoiceModeOptions & { disabled?: boolean }) {
  const { phase, status, isCapturing, isConnecting, isSpeaking, active, toggle } =
    useVoiceMode(options);

  return (
    <div className="flex shrink-0 items-center gap-2">
      <Button
        type="button"
        variant={isCapturing ? 'default' : 'outline'}
        size="sm"
        className="shrink-0"
        // An active or connecting capture must stay clickable regardless of
        // `disabled`/`sessionId` — it's the only control that calls stop(),
        // and losing the chat connection (or session id) must not strand
        // the mic running with no way to turn it off. Reserve the disabled
        // state for starting a new session.
        disabled={!active && (disabled || !options.sessionId)}
        title={status.title}
        onClick={toggle}
      >
        {isConnecting ? (
          <Spinner aria-hidden="true" />
        ) : isCapturing ? (
          <MicrophoneIcon
            className={isSpeaking ? 'animate-pulse motion-reduce:animate-none' : undefined}
          />
        ) : (
          <MicrophoneSlashIcon />
        )}
        {status.label}
      </Button>
      <VoiceStatusBadge phase={phase} />
    </div>
  );
}
