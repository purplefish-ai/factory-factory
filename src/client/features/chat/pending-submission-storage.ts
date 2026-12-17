import type { QueueMessageInput } from '@/shared/websocket';
import { ChatMessageSchema } from '@/shared/websocket/chat-message.schema';

const database = 'ff-pending-human-prompts';
const storeName = 'submissions';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore(storeName, {
        keyPath: ['scope', 'sessionId', 'frame.id'],
      });
      store.createIndex('sessionId', 'sessionId');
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
  list(scope: string, sessionId: string): Promise<QueueMessageInput[]>;
  write(
    scope: string,
    sessionId: string,
    frame: QueueMessageInput,
    previous?: string
  ): Promise<void>;
  remove(scope: string, sessionId: string, ids: string[]): Promise<void>;
}

export const pendingStore: PendingStore = {
  async list(scope, sessionId) {
    const rows = await transaction('readonly', (store) =>
      store.getAll(IDBKeyRange.bound([scope, sessionId], [scope, sessionId, []]))
    );
    return rows.map((row) => {
      const frame = ChatMessageSchema.parse(row.frame);
      if (frame.type !== 'queue_message') {
        throw new Error('Invalid pending submission');
      }
      return frame;
    });
  },
  async write(scope, sessionId, frame, previous) {
    await transaction('readwrite', (store) => {
      if (previous) {
        store.delete([scope, sessionId, previous]);
      }
      return store.add({ scope, sessionId, frame });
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

export async function discardPendingSession(sessionId: string) {
  await transaction('readwrite', (store) => {
    const request = store.index('sessionId').openCursor(sessionId);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        cursor.delete();
        cursor.continue();
      }
    };
    return request;
  });
}

export async function discardPendingOnSignOut() {
  await transaction('readwrite', (store) => store.clear());
}
