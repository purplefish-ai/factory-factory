import { z } from 'zod';
import { defineBrowserEvent } from './browser-events';

/**
 * Whether voice mode is capturing. The completion chime stays quiet while it
 * is, because the agent's reply is already spoken aloud.
 */
export const voiceModeEvents = defineBrowserEvent(
  'factoryfactory:voice-mode-changed',
  z.object({ active: z.boolean() })
);
