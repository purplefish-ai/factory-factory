import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { playSound } from '@/client/lib/sound';
import { voiceModeEvents } from '@/client/lib/voice-mode-events';
import { useMicCapture } from './use-mic-capture';
import { useVoicePlayback } from './use-voice-playback';
import {
  deriveVoicePhase,
  describeVoiceStatus,
  isCaptureActive,
  startsThinking,
  type VoicePhase,
  type VoiceStatus,
} from './voice-mode-state';

export interface UseVoiceModeOptions {
  sessionId: string | null;
  /** Called with the final transcript of each spoken utterance. */
  onFinalTranscript: (text: string, options?: { voiceMode?: boolean }) => void;
  /** Whether the agent turn is currently running — gates "please stop" detection. */
  running?: boolean;
  utteranceEndMs?: number;
  bargeInSustainedMs?: number;
}

export interface VoiceModeState {
  phase: VoicePhase;
  status: VoiceStatus;
  isCapturing: boolean;
  isConnecting: boolean;
  isSpeaking: boolean;
  /** Capture is on or connecting, so the toggle stops it. */
  active: boolean;
  toggle: () => void;
}

/**
 * Mic capture (STT, direct to Deepgram) and /voice playback (TTS of the
 * agent's replies) for one session. The caller mounts it per session and only
 * while voice mode is available, so unmounting stops both.
 *
 * Also wires the two Phase 4 behaviors: a spoken "please stop" cancels the
 * in-flight turn via soft_stop, and the user starting to talk immediately
 * pauses any in-progress TTS playback (barge-in).
 */
export function useVoiceMode({
  sessionId,
  onFinalTranscript,
  running = false,
  utteranceEndMs,
  bargeInSustainedMs,
}: UseVoiceModeOptions): VoiceModeState {
  // Drives useVoicePlayback directly (rather than useMicCapture's isCapturing)
  // to avoid a circular dependency: useMicCapture needs useVoicePlayback's
  // sendSoftStop/stopPlayback, so useVoicePlayback must be constructed first.
  const [voiceModeOn, setVoiceModeOn] = useState(false);
  const { isSpeaking, sendSoftStop, primeAudioContext, beginBargeIn, endBargeIn } =
    useVoicePlayback({ sessionId, enabled: voiceModeOn });
  const handleFinalTranscript = useCallback(
    (text: string) => onFinalTranscript(text, { voiceMode: true }),
    [onFinalTranscript]
  );
  const handleCaptureError = useCallback((message: string) => {
    toast.error(message);
    // Capture failed to start or dropped mid-session after we optimistically
    // flipped this on — make sure playback doesn't stay "enabled" without capture.
    setVoiceModeOn(false);
  }, []);
  const { isCapturing, isConnecting, error, start, stop } = useMicCapture({
    onFinalTranscript: handleFinalTranscript,
    running,
    onSoftStop: sendSoftStop,
    onSpeechDetected: beginBargeIn,
    onSpeechEnded: endBargeIn,
    utteranceEndMs,
    bargeInSustainedMs,
    onError: handleCaptureError,
  });

  useEffect(() => {
    return () => stop();
  }, [stop]);

  const facts = { isConnecting, isCapturing, isSpeaking, running };
  const phase = deriveVoicePhase(facts);

  // Always on whenever voice mode is on; no separate mute toggle.
  const previousPhase = useRef<VoicePhase>('off');
  useEffect(() => {
    if (startsThinking(previousPhase.current, phase)) {
      playSound('sounds/voice-thinking-start.mp3', { volume: 0.3 });
    }
    previousPhase.current = phase;
  }, [phase]);

  // WorkspaceNotificationManager, mounted once at the app root, keeps the
  // completion chime quiet while capturing. The cleanup reports "off" both on
  // toggle-off and on unmount (e.g. navigating away mid-session), so the
  // suppression can never get stuck on.
  useEffect(() => {
    voiceModeEvents.dispatch({ active: isCapturing });
    return () => voiceModeEvents.dispatch({ active: false });
  }, [isCapturing]);

  const active = isCaptureActive(facts);
  const toggle = useCallback(() => {
    if (active) {
      // Also cancels a still-connecting attempt rather than leaving the
      // user stuck on "Connecting…" with no way out.
      stop();
      setVoiceModeOn(false);
      return;
    }
    // Synchronously inside the click gesture — see primeAudioContext's
    // definition for why this can't happen later in an effect.
    primeAudioContext();
    setVoiceModeOn(true);
    void start();
  }, [active, start, stop, primeAudioContext]);

  return {
    phase,
    status: describeVoiceStatus(facts, error),
    isCapturing,
    isConnecting,
    isSpeaking,
    active,
    toggle,
  };
}
