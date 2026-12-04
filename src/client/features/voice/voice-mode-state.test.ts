import { describe, expect, it } from 'vitest';
import {
  deriveVoicePhase,
  describeVoiceStatus,
  isCaptureActive,
  startsThinking,
  type VoiceCaptureFacts,
  type VoicePhase,
} from './voice-mode-state';

const idle: VoiceCaptureFacts = {
  isConnecting: false,
  isCapturing: false,
  isSpeaking: false,
  running: false,
};

describe('deriveVoicePhase', () => {
  it.each<[Partial<VoiceCaptureFacts>, VoicePhase]>([
    [{}, 'off'],
    // Playback or a running turn without capture is still off.
    [{ isSpeaking: true, running: true }, 'off'],
    [{ isConnecting: true }, 'connecting'],
    [{ isConnecting: true, isCapturing: true, isSpeaking: true, running: true }, 'connecting'],
    [{ isCapturing: true }, 'listening'],
    [{ isCapturing: true, running: true }, 'thinking'],
    // Speech playback wins over a running turn.
    [{ isCapturing: true, isSpeaking: true, running: true }, 'speaking'],
    [{ isCapturing: true, isSpeaking: true }, 'speaking'],
  ])('maps %o to %s', (facts, phase) => {
    expect(deriveVoicePhase({ ...idle, ...facts })).toBe(phase);
  });
});

describe('startsThinking', () => {
  it('cues only the Listening to Thinking edge', () => {
    const phases: VoicePhase[] = ['off', 'connecting', 'speaking', 'thinking', 'listening'];
    const cued = phases.flatMap((previous) =>
      phases.filter((next) => startsThinking(previous, next)).map((next) => [previous, next])
    );
    expect(cued).toEqual([['listening', 'thinking']]);
  });
});

describe('isCaptureActive', () => {
  it('treats a connecting attempt as active so a click can cancel it', () => {
    expect(isCaptureActive({ isConnecting: false, isCapturing: false })).toBe(false);
    expect(isCaptureActive({ isConnecting: true, isCapturing: false })).toBe(true);
    expect(isCaptureActive({ isConnecting: false, isCapturing: true })).toBe(true);
  });
});

describe('describeVoiceStatus', () => {
  it('labels the button by capture state and offers the next action as its title', () => {
    expect(describeVoiceStatus({ isConnecting: false, isCapturing: false }, null)).toEqual({
      label: 'Voice off',
      title: 'Enter voice mode',
    });
    expect(describeVoiceStatus({ isConnecting: false, isCapturing: true }, null)).toEqual({
      label: 'Voice on',
      title: 'Exit voice mode',
    });
    expect(describeVoiceStatus({ isConnecting: true, isCapturing: false }, null)).toEqual({
      label: 'Connecting…',
      title: 'Connecting to Deepgram — speech is not captured yet. Click to cancel.',
    });
  });

  it('shows a capture error as the title without hiding whether voice is on', () => {
    expect(describeVoiceStatus({ isConnecting: true, isCapturing: false }, 'Mic denied')).toEqual({
      label: 'Voice off',
      title: 'Mic denied',
    });
    expect(describeVoiceStatus({ isConnecting: false, isCapturing: true }, 'Dropped')).toEqual({
      label: 'Voice on',
      title: 'Dropped',
    });
  });
});
