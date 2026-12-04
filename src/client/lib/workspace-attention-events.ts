import { z } from 'zod';
import { defineBrowserEvent } from './browser-events';

/** A workspace started waiting for the user's input, or finished its work. */
export const workspaceAttentionEvents = defineBrowserEvent(
  'factoryfactory:workspace-attention-required',
  z.object({ workspaceId: z.string().min(1) })
);
