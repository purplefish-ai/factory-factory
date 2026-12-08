import { z } from 'zod';

/** How long an agent session may sit idle before its processes are suspended. */
export const DEFAULT_IDLE_SESSION_SUSPEND_MINUTES = 30;

/** Whole minutes from 5 to a day; null turns suspension off. */
export const idleSessionSuspendMinutesSchema = z.number().int().min(5).max(1440).nullable();
