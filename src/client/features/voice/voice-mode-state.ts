import type { StatusTone } from '@/client/lib/status-tones';

/**
 * Single source of truth for what voice mode is currently doing — both the
 * status badge label/dot and the Listening→Thinking transition sound are
 * derived from this, so they can never disagree about the current phase.
 */
export type VoicePhase = 'off' | 'connecting' | 'speaking' | 'thinking' | 'listening';

export interface VoiceCaptureFacts {
  isConnecting: boolean;
  isCapturing: boolean;
  isSpeaking: boolean;
  /** Whether the agent turn is running. */
  running: boolean;
}

/**
 * The mic keeps capturing the whole time voice mode is on (to catch a
 * stop-phrase mid-turn and to detect barge-in), so capture alone can't tell
 * "still waiting for you to finish talking" from "your turn was sent and the
 * agent is working on it". `running` draws that line: once the turn runs and
 * nothing is being spoken, the phase is Thinking even though capture never
 * stopped.
 */
export function deriveVoicePhase({
  isConnecting,
  isCapturing,
  isSpeaking,
  running,
}: VoiceCaptureFacts): VoicePhase {
  if (isConnecting) {
    return 'connecting';
  }
  if (!isCapturing) {
    return 'off';
  }
  if (isSpeaking) {
    return 'speaking';
  }
  return running ? 'thinking' : 'listening';
}

/**
 * The cue for a user who has looked away: a captured utterance was sent and
 * the agent started working. Only the Listening→Thinking edge; Connecting→
 * Thinking and Speaking→Thinking are common and would make it noise.
 */
export function startsThinking(previous: VoicePhase, next: VoicePhase): boolean {
  return previous === 'listening' && next === 'thinking';
}

/** A click stops an active or connecting capture, and otherwise starts one. */
export function isCaptureActive({
  isConnecting,
  isCapturing,
}: Pick<VoiceCaptureFacts, 'isConnecting' | 'isCapturing'>): boolean {
  return isCapturing || isConnecting;
}

export interface VoiceStatus {
  label: string;
  title: string;
}

export function describeVoiceStatus(
  { isConnecting, isCapturing }: Pick<VoiceCaptureFacts, 'isConnecting' | 'isCapturing'>,
  error: string | null
): VoiceStatus {
  if (error) {
    return { label: isCapturing ? 'Voice on' : 'Voice off', title: error };
  }
  if (isConnecting) {
    return {
      label: 'Connecting…',
      title: 'Connecting to Deepgram — speech is not captured yet. Click to cancel.',
    };
  }
  if (isCapturing) {
    return { label: 'Voice on', title: 'Exit voice mode' };
  }
  return { label: 'Voice off', title: 'Enter voice mode' };
}

export const VOICE_PHASE_LABELS: Record<Exclude<VoicePhase, 'off'>, string> = {
  connecting: 'Connecting',
  speaking: 'Speaking',
  thinking: 'Thinking',
  listening: 'Listening',
};

export const VOICE_PHASE_TONES: Record<Exclude<VoicePhase, 'off'>, StatusTone> = {
  connecting: 'neutral',
  speaking: 'info',
  thinking: 'working',
  listening: 'success',
};
