import { z } from 'zod';
import { sessionLaunchSelectionSnapshotSchema } from '@/client/features/session-selection';
import { AttachmentSchema } from '@/shared/websocket';
import { resetWorkspaceCreationDrops } from './workspace-creation-drop-queue';
import { WorkspaceDraftRevisions } from './workspace-draft-revisions';

export const workspaceCreationDraftSchema = z.object({
  schemaVersion: z.literal(1),
  revision: z.string().min(1),
  prompt: z.string(),
  attachments: z.array(AttachmentSchema),
  ratchetEnabled: z.boolean(),
  ratchetInitialized: z.boolean().default(true),
  launchSelection: sessionLaunchSelectionSnapshotSchema.optional(),
  mode: z.enum(['STANDARD', 'PERIODIC_TASK']),
  cadence: z.enum(['EVERY_MINUTE', 'EVERY_FIVE_MINUTES', 'DAILY', 'WEEKLY', 'MONTHLY']),
  scheduledTime: z.string(),
  runOnCreate: z.boolean().default(true),
});
export type WorkspaceCreationDraft = z.infer<typeof workspaceCreationDraftSchema>;
export function createWorkspaceCreationDraft(): WorkspaceCreationDraft {
  return {
    schemaVersion: 1,
    revision: crypto.randomUUID(),
    prompt: '',
    attachments: [],
    ratchetEnabled: false,
    ratchetInitialized: false,
    mode: 'STANDARD',
    cadence: 'DAILY',
    scheduledTime: '',
    runOnCreate: true,
  };
}

export const WORKSPACE_DRAFT_DATABASE_NAME = 'factory-factory-workspace-drafts';
export const WORKSPACE_DRAFT_DATABASE_VERSION = 1;
export const WORKSPACE_DRAFT_STORE_NAME = 'drafts';

export interface WorkspaceDraftSnapshot {
  hasUnreadableDraft: boolean;
  draft: WorkspaceCreationDraft | null;
  isRestoring: boolean;
  generation: number;
  persistenceError: string | null;
}
interface Entry {
  projectId: string;
  snapshot: WorkspaceDraftSnapshot;
  listeners: Set<() => void>;
  loading?: Promise<WorkspaceCreationDraft | null>;
  queue: Promise<unknown>;
  revisions: WorkspaceDraftRevisions;
}
const entries = new Map<string, Entry>();
function entryFor(projectId: string): Entry {
  let entry = entries.get(projectId);
  if (!entry) {
    entry = {
      projectId,
      snapshot: {
        hasUnreadableDraft: false,
        draft: null,
        isRestoring: true,
        persistenceError: null,
        generation: 0,
      },
      listeners: new Set(),
      queue: Promise.resolve(),
      revisions: new WorkspaceDraftRevisions(),
    };
    entries.set(projectId, entry);
  }
  return entry;
}
function publish(entry: Entry, patch: Partial<WorkspaceDraftSnapshot>) {
  const previousGeneration = entry.snapshot.generation;
  entry.snapshot = { ...entry.snapshot, ...patch };
  if (entry.snapshot.generation !== previousGeneration) {
    // Sidebar and board drops queue outside this module until it loads.
    resetWorkspaceCreationDrops(entry.projectId);
  }
  entry.listeners.forEach((listener) => listener());
}
export function getWorkspaceCreationDraftSnapshot(projectId: string) {
  return entryFor(projectId).snapshot;
}
export function subscribeWorkspaceCreationDraft(projectId: string, listener: () => void) {
  const entry = entryFor(projectId);
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

let opening: Promise<IDBDatabase> | undefined;
function openDatabase() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    let finished = false;
    const fail = () => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        reject(new Error('Draft storage is unavailable'));
      }
    };
    const timer = setTimeout(fail, 1500);
    try {
      const request = indexedDB.open(
        WORKSPACE_DRAFT_DATABASE_NAME,
        WORKSPACE_DRAFT_DATABASE_VERSION
      );
      request.onupgradeneeded = () => request.result.createObjectStore(WORKSPACE_DRAFT_STORE_NAME);
      request.onerror = fail;
      request.onblocked = fail;
      request.onsuccess = () => {
        if (finished) {
          request.result.close();
          return;
        }
        finished = true;
        clearTimeout(timer);
        const database = request.result;
        database.onversionchange = () => {
          database.close();
          opening = undefined;
        };
        resolve(database);
      };
    } catch {
      fail();
    }
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}
async function transact<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore, result: (value: T) => void) => void
): Promise<T> {
  const database = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const transaction = database.transaction(WORKSPACE_DRAFT_STORE_NAME, mode);
    let result: T;
    const timer = setTimeout(() => {
      transaction.abort();
      reject(new Error('Draft storage timed out'));
    }, 1500);
    transaction.oncomplete = () => {
      clearTimeout(timer);
      resolve(result);
    };
    transaction.onabort = transaction.onerror = () => {
      clearTimeout(timer);
      reject(transaction.error ?? new Error('Draft storage failed'));
    };
    try {
      action(transaction.objectStore(WORKSPACE_DRAFT_STORE_NAME), (value) => {
        result = value;
      });
    } catch (error) {
      clearTimeout(timer);
      transaction.abort();
      reject(error);
    }
  });
}
function enqueue<T>(entry: Entry, action: () => Promise<T>): Promise<T> {
  const pending = entry.queue.then(action);
  entry.queue = pending.catch(() => undefined);
  return pending;
}
export function loadWorkspaceCreationDraft(
  projectId: string
): Promise<WorkspaceCreationDraft | null> {
  const entry = entryFor(projectId);
  if (!entry.snapshot.isRestoring) {
    return Promise.resolve(entry.snapshot.draft);
  }
  entry.loading ??= enqueue(entry, async () => {
    try {
      const raw = await transact<unknown>('readonly', (store, result) => {
        const request = store.get(projectId);
        request.onsuccess = () => result(request.result);
      });
      const parsed = workspaceCreationDraftSchema.safeParse(raw);
      if (raw !== undefined && !parsed.success) {
        publish(entry, { hasUnreadableDraft: true });
        throw new Error('Invalid saved draft');
      }
      const draft = parsed.success ? parsed.data : null;
      if (entry.snapshot.isRestoring) {
        if (draft) {
          entry.revisions.persisted(draft.revision, entry.revisions.edit(draft));
        }
        publish(entry, { draft, isRestoring: false });
      }
      return entry.snapshot.draft;
    } catch (cause) {
      const message =
        'Your draft and attachments could not be restored. Changes may not survive a refresh.';
      publish(entry, { isRestoring: false, persistenceError: message });
      throw new Error(message, { cause });
    }
  });
  return entry.loading;
}
export function saveWorkspaceCreationDraft(
  projectId: string,
  draft: WorkspaceCreationDraft
): Promise<void> {
  const entry = entryFor(projectId);
  if (entry.revisions.isCleared(draft)) {
    return Promise.resolve();
  }
  const order = entry.revisions.edit(draft);
  // Publish before any await: navigating away immediately must retain this edit.
  publish(entry, { draft, isRestoring: false, hasUnreadableDraft: false });
  return enqueue(entry, async () => {
    try {
      await transact<undefined>('readwrite', (store) => {
        store.put(draft, projectId);
      });
      entry.revisions.persisted(draft.revision, order);
      publish(entry, { persistenceError: null });
    } catch (cause) {
      const message =
        'Your draft could not be saved. Keep this tab open to retain instructions and attachments.';
      publish(entry, { persistenceError: message });
      throw new Error(message, { cause });
    }
  });
}
export function pinWorkspaceCreationDraft(projectId: string, revision: string): () => void {
  return entryFor(projectId).revisions.pin(revision);
}
export function clearWorkspaceCreationDraft(
  projectId: string,
  expectedRevision: string
): Promise<boolean> {
  const entry = entryFor(projectId);
  const order = entry.revisions.clear(expectedRevision);
  const matches = entry.snapshot.draft?.revision === expectedRevision;
  if (matches) {
    publish(entry, { draft: null, isRestoring: false, generation: entry.snapshot.generation + 1 });
  }
  return enqueue(entry, async () => {
    try {
      let deletedRevision: string | undefined;
      const cleared = await transact<boolean>('readwrite', (store, result) => {
        const request = store.get(projectId);
        request.onsuccess = () => {
          const parsed = workspaceCreationDraftSchema.safeParse(request.result);
          const matching =
            parsed.success &&
            entry.revisions.canClear(expectedRevision, parsed.data.revision, order);
          if (matching) {
            store.delete(projectId);
            deletedRevision = parsed.data.revision;
          }
          result(matching);
        };
      });
      if (deletedRevision) {
        entry.revisions.deleted(deletedRevision);
      }
      if (entry.snapshot.draft === null) {
        publish(entry, { persistenceError: null });
      }
      return cleared || matches;
    } catch (cause) {
      const message = 'Your saved draft could not be cleared. It may return after a refresh.';
      publish(entry, { persistenceError: message });
      throw new Error(message, { cause });
    }
  });
}

/** Explicit discard also allows removing a record that failed schema validation. */
export function discardWorkspaceCreationDraft(projectId: string): Promise<boolean> {
  const entry = entryFor(projectId);
  if (!entry.snapshot.hasUnreadableDraft) {
    const revision = entry.snapshot.draft?.revision;
    if (revision) {
      return clearWorkspaceCreationDraft(projectId, revision);
    }
    // A fresh form may already have file reads in flight before it has a saved draft.
    publish(entry, { generation: entry.snapshot.generation + 1 });
    return Promise.resolve(false);
  }
  const captured = entry.snapshot;
  return enqueue(entry, async () => {
    try {
      const outcome = await transact<{ discarded: boolean; draft: WorkspaceCreationDraft | null }>(
        'readwrite',
        (store, result) => {
          const request = store.get(projectId);
          request.onsuccess = () => {
            const parsed = workspaceCreationDraftSchema.safeParse(request.result);
            const invalid = request.result !== undefined && !parsed.success;
            if (invalid) {
              store.delete(projectId);
            }
            result({ discarded: invalid, draft: parsed.success ? parsed.data : null });
          };
        }
      );
      if (
        entry.snapshot.generation === captured.generation &&
        entry.snapshot.draft === captured.draft
      ) {
        if (outcome.draft) {
          entry.revisions.persisted(outcome.draft.revision, entry.revisions.edit(outcome.draft));
        }
        publish(entry, {
          draft: outcome.draft,
          hasUnreadableDraft: false,
          persistenceError: null,
          generation: captured.generation + 1,
        });
      }
      return outcome.discarded;
    } catch (cause) {
      const message = 'Your saved draft could not be cleared. It may return after a refresh.';
      publish(entry, { persistenceError: message });
      throw new Error(message, { cause });
    }
  });
}
