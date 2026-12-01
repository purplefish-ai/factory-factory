import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { widgetMcpGrantEnv } from '@/backend/lib/widget-mcp-grant';
import { createLogger } from '@/backend/services/logger.service';
import type { SessionDomainService } from '@/backend/services/session';
import type { ChatMessage } from '@/shared/acp-protocol';
import {
  type WidgetPublication,
  WidgetPublicationSchema,
} from '@/shared/acp-protocol/protocol/widget-surface';

const maxWidgets = 16;
const logger = createLogger('widget-spike');
const StoredWidgetSchema = z.object({
  timestamp: z.iso.datetime(),
  widget: WidgetPublicationSchema,
});
const StoredWidgetsSchema = z.object({
  identityKey: z.string(),
  records: z.array(StoredWidgetSchema).max(maxWidgets),
});
type StoredWidget = z.infer<typeof StoredWidgetSchema>;
type Runtime = { sessionId: string; workspaceId: string; isActive(): boolean };
type Identity = { workspaceId: string; providerSessionId: string | null };

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function toChatMessage(record: StoredWidget, identityKey: string): ChatMessage {
  const { timestamp, widget } = record;
  return {
    id: `widget:${identityKey}:${widget.publicationId}`,
    source: 'agent',
    order: 0,
    timestamp,
    message: { type: 'widget_surface', widget, timestamp },
  };
}

function unavailable(): ApplicationError {
  return new ApplicationError('NOT_FOUND', 'Widget publication is unavailable for this runtime.');
}

function readWidgets(path: string, identityKey: string): StoredWidget[] {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
  const state = StoredWidgetsSchema.parse(JSON.parse(raw));
  if (state.identityKey !== identityKey) {
    // The provider fence has confirmed the currently owning identity. Keep
    // only its history in this sandbox sidecar after observing a rollover.
    rmSync(path, { force: true });
    return [];
  }
  return state.records;
}

function persistWidget(
  directory: string,
  path: string,
  identityKey: string,
  widget: WidgetPublication
) {
  const records = readWidgets(path, identityKey);
  const existing = records.find((entry) => entry.widget.publicationId === widget.publicationId);
  if (existing) {
    if (!isDeepStrictEqual(existing.widget, widget)) {
      throw new ApplicationError(
        'CONFLICT',
        'This widget publication id already has different content.'
      );
    }
    return existing;
  }
  if (records.length >= maxWidgets) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'This conversation has reached its widget limit.'
    );
  }

  // These bounded operations commit synchronously under the incarnation and
  // provider history fences. Rename exposes either the previous or the new file.
  const record = { timestamp: new Date().toISOString(), widget };
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = `${path}.tmp`;
  try {
    rmSync(staging, { force: true });
    writeFileSync(staging, JSON.stringify({ identityKey, records: [...records, record] }), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(staging, path);
  } finally {
    rmSync(staging, { force: true });
  }
  return record;
}

/** Prototype only. Bound each live session to one provider-scoped sandbox sidecar. */
export function createWidgetSpike(deps: {
  baseDir: string;
  readIdentity(sessionId: string): Promise<Identity | null>;
  domain: Pick<
    SessionDomainService,
    'createProviderHistoryFence' | 'upsertLifecycleMessage' | 'emitSessionSnapshot' | 'on' | 'off'
  >;
}) {
  const directory = join(deps.baseDir, 'widget-spike');
  const grants = new Map<string, Runtime>();
  const sessionPath = (sessionId: string) => join(directory, `${digest(sessionId)}.json`);

  let disposed = false;

  function removeSessionWidgets(sessionId: string) {
    for (const [key, runtime] of grants) {
      if (runtime.sessionId === sessionId) {
        grants.delete(key);
      }
    }
    try {
      const path = sessionPath(sessionId);
      rmSync(path, { force: true });
      rmSync(`${path}.tmp`, { force: true });
    } catch {
      logger.warn('Unable to remove widget prototype sidecar', { sessionId });
    }
  }

  deps.domain.on('session_permanently_deleted', removeSessionWidgets);

  return {
    dispose() {
      disposed = true;
      grants.clear();
      deps.domain.off('session_permanently_deleted', removeSessionWidgets);
    },

    prepareMcpGrant(runtime: Runtime, workspaceMcpToken?: string) {
      if (disposed) {
        throw unavailable();
      }
      // One secret is redacted by the existing ACP grant bridge. When both tools
      // are available the same runtime grant is authorized by each service.
      const token = workspaceMcpToken ?? `ffwg_${randomBytes(32).toString('base64url')}`;
      const key = digest(token);
      grants.set(key, runtime);
      return {
        token,
        environment: { [widgetMcpGrantEnv]: token },
        revoke: () => grants.delete(key),
      };
    },

    async publish(authorization: string | undefined, widget: WidgetPublication): Promise<void> {
      const token = /^Bearer (ff(?:st|wg)_[A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
      const key = token ? digest(token) : '';
      const runtime = grants.get(key);
      if (!runtime?.isActive()) {
        throw unavailable();
      }
      const identity = await deps.readIdentity(runtime.sessionId);
      if (
        !identity?.providerSessionId ||
        identity.workspaceId !== runtime.workspaceId ||
        grants.get(key) !== runtime ||
        !runtime.isActive()
      ) {
        throw unavailable();
      }

      const isCurrentProvider = deps.domain.createProviderHistoryFence(
        runtime.sessionId,
        identity.providerSessionId
      );
      if (!isCurrentProvider?.()) {
        throw unavailable();
      }

      const identityKey = digest(JSON.stringify([runtime.sessionId, identity.providerSessionId]));
      const record = persistWidget(directory, sessionPath(runtime.sessionId), identityKey, widget);
      deps.domain.upsertLifecycleMessage(runtime.sessionId, toChatMessage(record, identityKey));
      // A retry also repairs delivery when the original snapshot was missed.
      deps.domain.emitSessionSnapshot(runtime.sessionId);
    },

    async hydrate(sessionId: string): Promise<void> {
      if (disposed) {
        return;
      }
      try {
        const identity = await deps.readIdentity(sessionId);
        if (disposed || !identity?.providerSessionId) {
          return;
        }
        const identityKey = digest(JSON.stringify([sessionId, identity.providerSessionId]));
        const isCurrent = deps.domain.createProviderHistoryFence(
          sessionId,
          identity.providerSessionId
        );
        if (!isCurrent?.()) {
          return;
        }
        for (const record of readWidgets(sessionPath(sessionId), identityKey)) {
          deps.domain.upsertLifecycleMessage(sessionId, toChatMessage(record, identityKey));
        }
      } catch {
        logger.warn('Unable to hydrate widget prototype transcript', { sessionId });
      }
    },
  };
}
