import { createHash } from 'node:crypto';
import { getDatabasePath } from '@/backend/lib/env';

// Keep the local database path out of browser storage and wire responses.
export function promptStorageScope() {
  return createHash('sha256').update(getDatabasePath()).digest('hex');
}
