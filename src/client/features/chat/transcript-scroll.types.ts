import type { TranscriptHistoryControls } from './use-transcript-history';

export type TranscriptIntent = 'following' | 'reading';

export interface TranscriptPosition {
  intent: TranscriptIntent;
  top: number;
  left: number;
  /** Viewport top relative to row start; negative in leading padding or a gap. */
  anchor?: { key: string; offset: number };
}

export interface TranscriptScrollOptions {
  identity: string;
  active: boolean;
  ready: boolean;
  initialIntent: TranscriptIntent;
  initialPosition: TranscriptPosition | null;
  /** A new token resumes following after a local message submission. */
  followRequest?: object;
  history?: TranscriptHistoryControls;
  /** Applied once after this navigation's chat hydrates. */
  requestAnchor?: {
    navigationKey: string;
    requestId?: string;
    toolUseId?: string;
    messageId?: string;
  };
  onPositionChange?: (position: TranscriptPosition) => void;
}

export interface TranscriptScrollState {
  intent: TranscriptIntent;
  phase: 'suspended' | 'restoring' | 'ready';
}

export interface TranscriptScrollPort {
  cancelPositioning(): void;
  scrollToEnd(): void;
  capturePosition(intent: TranscriptIntent): TranscriptPosition;
  restorePosition(position: TranscriptPosition): { measured: boolean; reached: boolean };
  requestFrame(callback: () => void): number;
  cancelFrame(handle: number): void;
}
