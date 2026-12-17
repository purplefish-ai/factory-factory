import type { QueueMessageInput } from '@/shared/websocket';
import { ChatMessageSchema } from '@/shared/websocket/chat-message.schema';

const database = 'ff-pending-human-prompts';
const storeName = 'submissions';
let lastSavedAt = 0;

// The composite primary key ends in a string message ID.
function sessionRange(scope: string, sessionId: string) {
  return IDBKeyRange.bound([scope, sessionId], [scope, sessionId, []]);
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName, {
        keyPath: ['scope', 'sessionId', 'frame.id'],
      });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// A request's success alone does not mean its containing transaction committed.
async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      tx.onabort = () => reject(tx.error);
      try {
        const result = run(tx.objectStore(storeName));
        tx.oncomplete = () => resolve(result.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export interface PendingStore {
  list(scope: string, sessionId: string, onInvalid?: () => void): Promise<QueueMessageInput[]>;
  write(
    scope: string,
    sessionId: string,
    frame: QueueMessageInput,
    previous?: string
  ): Promise<void>;
  remove(scope: string, sessionId: string, ids: string[]): Promise<void>;
}

export const pendingStore: PendingStore = {
  async list(scope, sessionId, onInvalid) {
    const rows: { frame: unknown; savedAt?: number }[] = await transaction('readonly', (store) =>
      store.getAll(sessionRange(scope, sessionId))
    );
    // Older rows have no timestamp. Leave unreadable rows intact for recovery.
    rows.sort((a, b) => (a.savedAt ?? 0) - (b.savedAt ?? 0));
    const messages: QueueMessageInput[] = [];
    for (const row of rows) {
      const parsed = ChatMessageSchema.safeParse(row.frame);
      if (parsed.success && parsed.data.type === 'queue_message') {
        messages.push(parsed.data);
      } else {
        onInvalid?.();
      }
    }
    return messages;
  },
  async write(scope, sessionId, frame, previous) {
    await transaction('readwrite', (store) => {
      if (previous) {
        store.delete([scope, sessionId, previous]);
      }
      // Preserve order for writes within the same clock tick.
      lastSavedAt = Math.max(lastSavedAt + 1, Date.now());
      return store.add({ scope, sessionId, frame, savedAt: lastSavedAt });
    });
  },
  async remove(scope, sessionId, ids) {
    const [first, ...others] = ids;
    if (!first) {
      return;
    }
    await transaction('readwrite', (store) => {
      for (const id of others) {
        store.delete([scope, sessionId, id]);
      }
      return store.delete([scope, sessionId, first]);
    });
  },
};

export async function discardPendingSession(scope: string, sessionId: string) {
  await transaction('readwrite', (store) => store.delete(sessionRange(scope, sessionId)));
}

export async function discardPendingOnSignOut() {
  await transaction('readwrite', (store) => store.clear());
}
