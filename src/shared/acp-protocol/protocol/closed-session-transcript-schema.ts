import { z } from 'zod';
import { ArchivedJsonRecordSchema } from './archived-content-schema';

/** Compatible read DTO: envelope extensions and legacy rows remain opaque JSON. */
export const ClosedSessionReadTranscriptSchema = ArchivedJsonRecordSchema.transform(
  (value, ctx) => {
    if (!Array.isArray(value.messages)) {
      ctx.issues.push({
        code: 'custom',
        message: 'Expected a messages JSON array',
        path: ['messages'],
        input: value.messages,
      });
      return z.NEVER;
    }
    // Spread preserves own reserved keys while inference requires validated messages.
    return { ...value, messages: value.messages };
  }
);

export type ClosedSessionReadTranscript = z.infer<typeof ClosedSessionReadTranscriptSchema>;

// JSON.parse already produces fresh plain data with own reserved keys. The
// only non-JSON values it can yield are overflowing numbers (e.g. 1e400).
// Check these in place instead of rebuilding every object on both ends.
function finiteJson(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (!value || typeof value !== 'object') {
    return true;
  }
  return Array.isArray(value) ? value.every(finiteJson) : Object.values(value).every(finiteJson);
}

function isDecodedTranscript(value: unknown): value is ClosedSessionReadTranscript {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'messages' in value &&
    Object.hasOwn(value, 'messages') &&
    Array.isArray(value.messages) &&
    finiteJson(value)
  );
}

export function parseClosedSessionReadTranscript(serialized: unknown) {
  const value: unknown = JSON.parse(z.string().parse(serialized));
  return isDecodedTranscript(value) ? value : ClosedSessionReadTranscriptSchema.parse(value);
}
