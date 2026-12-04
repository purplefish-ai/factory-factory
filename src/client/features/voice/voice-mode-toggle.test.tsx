// @vitest-environment jsdom
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { voiceModeEvents } from '@/client/lib/voice-mode-events';
import type { UseMicCaptureOptions } from './use-mic-capture';
import { VoiceModeToggle } from './voice-mode-toggle';

const capture = vi.hoisted(() => ({
  isCapturing: false,
  isConnecting: false,
  error: null,
  start: vi.fn(),
  stop: vi.fn(),
  options: null as UseMicCaptureOptions | null,
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { error: toastError } }));
vi.mock('./use-mic-capture', () => ({
  useMicCapture: (options: UseMicCaptureOptions) => {
    capture.options = options;
    return capture;
  },
}));
const playback = vi.hoisted(() => ({ enabled: false, isSpeaking: false }));
vi.mock('./use-voice-playback', () => ({
  useVoicePlayback: (options: { enabled: boolean }) => {
    playback.enabled = options.enabled;
    return { isSpeaking: playback.isSpeaking, primeAudioContext: vi.fn() };
  },
}));
const voiceConfig = vi.hoisted(() => ({ data: { enabled: true, hasApiKey: true } }));
vi.mock('@/client/data/trpc', () => ({
  trpc: {
    voice: { getConfig: { useQuery: () => ({ data: { ...voiceConfig.data } }) } },
  },
}));
const playSound = vi.hoisted(() => vi.fn());
vi.mock('@/client/lib/sound', () => ({ playSound }));

beforeEach(() => {
  capture.isCapturing = false;
  capture.isConnecting = false;
  capture.start.mockClear();
  capture.stop.mockClear();
  playback.isSpeaking = false;
  voiceConfig.data = { enabled: true, hasApiKey: true };
  playSound.mockClear();
});

function mount() {
  const container = document.createElement('div');
  const root = createRoot(container);
  return {
    container,
    render: (props: { sessionId?: string | null; running?: boolean } = {}) =>
      flushSync(() =>
        root.render(
          <VoiceModeToggle
            sessionId={props.sessionId === undefined ? 'session-1' : props.sessionId}
            running={props.running}
            onFinalTranscript={vi.fn()}
          />
        )
      ),
    unmount: () => flushSync(() => root.unmount()),
  };
}

describe('VoiceModeToggle session invalidation', () => {
  it.each([
    ['capturing', null],
    ['connecting', null],
    ['capturing', 'session-2'],
    ['connecting', 'session-2'],
  ] as const)('stops %s when the selected session changes to %s', (phase, nextSessionId) => {
    capture.isCapturing = phase === 'capturing';
    capture.isConnecting = phase === 'connecting';
    capture.stop.mockClear();
    const container = document.createElement('div');
    const root = createRoot(container);
    const render = (sessionId: string | null) =>
      flushSync(() =>
        root.render(<VoiceModeToggle sessionId={sessionId} onFinalTranscript={vi.fn()} />)
      );
    try {
      render('session-1');
      expect(capture.stop).not.toHaveBeenCalled();
      render('session-1');
      expect(capture.stop).not.toHaveBeenCalled();
      render(nextSessionId);
      expect(capture.stop).toHaveBeenCalledOnce();
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

describe('VoiceModeToggle capture errors', () => {
  it('toasts each capture failure and turns voice mode back off', () => {
    capture.isCapturing = false;
    capture.isConnecting = false;
    const container = document.createElement('div');
    const root = createRoot(container);
    const button = () => container.querySelector('button');
    try {
      flushSync(() =>
        root.render(<VoiceModeToggle sessionId="session-1" onFinalTranscript={vi.fn()} />)
      );
      flushSync(() => button()?.click());
      expect(capture.start).toHaveBeenCalled();
      expect(playback.enabled).toBe(true);

      flushSync(() => capture.options?.onError?.('Microphone access was denied'));
      expect(toastError).toHaveBeenCalledWith('Microphone access was denied');
      expect(playback.enabled).toBe(false);
    } finally {
      flushSync(() => root.unmount());
    }
  });
});

describe('VoiceModeToggle availability', () => {
  it.each([
    ['disables voice mode', { enabled: false, hasApiKey: true }],
    ['removes the API key', { enabled: true, hasApiKey: false }],
  ])('stops capture and hides when an admin %s', (_change, nextConfig) => {
    capture.isCapturing = true;
    const view = mount();
    try {
      view.render();
      expect(view.container.querySelector('button')).not.toBeNull();
      expect(capture.stop).not.toHaveBeenCalled();
      voiceConfig.data = nextConfig;
      view.render();
      expect(capture.stop).toHaveBeenCalledOnce();
      expect(view.container.innerHTML).toBe('');
    } finally {
      view.unmount();
    }
  });
});

describe('VoiceModeToggle voice mode channel', () => {
  it('reports capture changes and reports off when unmounted mid-capture', () => {
    const reports: boolean[] = [];
    const unsubscribe = voiceModeEvents.subscribe(({ active }) => reports.push(active));
    const view = mount();
    try {
      view.render();
      capture.isCapturing = true;
      view.render();
      view.unmount();
      expect(reports).toEqual([false, false, true, false]);
    } finally {
      unsubscribe();
    }
  });
});

describe('VoiceModeToggle thinking cue', () => {
  it('plays once when a captured turn starts running, not when playback ends into it', () => {
    capture.isCapturing = true;
    const view = mount();
    try {
      view.render({ running: false });
      view.render({ running: true });
      expect(playSound).toHaveBeenCalledExactlyOnceWith('sounds/voice-thinking-start.mp3', {
        volume: 0.3,
      });
      expect(view.container.querySelector('output')?.textContent).toBe('Thinking');

      playback.isSpeaking = true;
      view.render({ running: true });
      playback.isSpeaking = false;
      view.render({ running: true });
      expect(playSound).toHaveBeenCalledOnce();
    } finally {
      view.unmount();
    }
  });
});
