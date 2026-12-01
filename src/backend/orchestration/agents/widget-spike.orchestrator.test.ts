import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  SESSION_OUTBOUND_EVENT,
  SessionDomainService,
  type SessionOutboundEvent,
  sessionEventBus,
} from '@/backend/services/session';
import type { WidgetPublication } from '@/shared/acp-protocol/protocol/widget-surface';
import { createWidgetSpike } from './widget-spike.orchestrator';

const publication: WidgetPublication = {
  publicationId: 'test-summary',
  fallback: '42 passed, 2 failed',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'chat-test-run',
      catalogId: 'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json',
      components: [{ id: 'root', component: 'Text', text: '42 passed, 2 failed' }],
    },
  },
};

const testDirs: string[] = [];
afterEach(() => {
  for (const path of testDirs.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

function createTest(beforeIdentityRead = () => Promise.resolve()) {
  const baseDir = mkdtempSync(join(tmpdir(), 'ff-widgets-test-'));
  testDirs.push(baseDir);
  let providerSessionId = 'provider-1';
  let isActive = true;
  const readIdentity = async () => {
    const identity = { workspaceId: 'workspace-1', providerSessionId };
    await beforeIdentityRead();
    return identity;
  };
  const restart = () => {
    const domain = new SessionDomainService();
    const widgets = createWidgetSpike({ domain, baseDir, readIdentity });
    return { domain, widgets };
  };
  const { domain, widgets } = restart();
  const grant = widgets.prepareMcpGrant({
    sessionId: 'session-1',
    workspaceId: 'workspace-1',
    isActive: () => isActive,
  });
  const authorization = `Bearer ${grant.token}`;
  return {
    domain,
    widgets,
    authorization,
    storedFiles: () => readdirSync(join(baseDir, 'widget-spike')),
    revoke: grant.revoke,
    restart,
    changeProviderIdentity(id = 'provider-2') {
      providerSessionId = id;
    },
    stop() {
      isActive = false;
    },
  };
}

describe('widget prototype publication', () => {
  it('publishes one stable transcript row across retries and a new application graph', async () => {
    const { domain, widgets, authorization, restart } = createTest();
    await widgets.publish(authorization, publication);
    await widgets.publish(authorization, publication);

    const live = domain.getTranscriptSnapshot('session-1');
    expect(live).toHaveLength(1);
    expect(live[0]?.message).toMatchObject({ type: 'widget_surface', widget: publication });

    const restarted = restart();
    await restarted.widgets.hydrate('session-1');
    await restarted.widgets.hydrate('session-1');
    expect(restarted.domain.getTranscriptSnapshot('session-1')).toEqual(live);
    await restarted.widgets.hydrate('another-session');
    expect(restarted.domain.getTranscriptSnapshot('another-session')).toEqual([]);
  });

  it('detaches the deletion listener and revokes grants on disposal while retaining replay data', async () => {
    const { domain, widgets, authorization, restart } = createTest();
    await widgets.publish(authorization, publication);
    const live = domain.getTranscriptSnapshot('session-1');
    expect(domain.listenerCount('session_permanently_deleted')).toBe(1);

    widgets.dispose();
    widgets.dispose();

    expect(domain.listenerCount('session_permanently_deleted')).toBe(0);
    await expect(widgets.publish(authorization, publication)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(() =>
      widgets.prepareMcpGrant({
        sessionId: 'session-1',
        workspaceId: 'workspace-1',
        isActive: () => true,
      })
    ).toThrow();

    const restarted = restart();
    await restarted.widgets.hydrate('session-1');
    expect(restarted.domain.getTranscriptSnapshot('session-1')).toEqual(live);
  });

  it('refuses to replace a durable card under the same publication id', async () => {
    const { domain, widgets, authorization } = createTest();
    await widgets.publish(authorization, publication);
    await expect(
      widgets.publish(authorization, { ...publication, fallback: 'different result' })
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(domain.getTranscriptSnapshot('session-1')[0]?.message).toMatchObject({
      widget: publication,
    });
  });

  it('rebroadcasts an identical retry if a viewer missed the first publication', async () => {
    const { widgets, authorization } = createTest();
    await widgets.publish(authorization, publication);

    const events: SessionOutboundEvent[] = [];
    const collect = (event: SessionOutboundEvent) => events.push(event);
    sessionEventBus.on(SESSION_OUTBOUND_EVENT, collect);
    try {
      await widgets.publish(authorization, publication);
      expect(events).toMatchObject([
        {
          sessionId: 'session-1',
          payload: {
            type: 'session_snapshot',
            messages: [{ message: { type: 'widget_surface', widget: publication } }],
          },
        },
      ]);
    } finally {
      sessionEventBus.off(SESSION_OUTBOUND_EVENT, collect);
    }
  });

  it('rejects a retired runtime before it can publish', async () => {
    const { domain, widgets, authorization, stop } = createTest();
    stop();
    await expect(widgets.publish(authorization, publication)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(domain.getTranscriptSnapshot('session-1')).toEqual([]);
  });

  it('rejects a grant revoked during an identity read before committing', async () => {
    const identityRead = Promise.withResolvers<void>();
    const { domain, widgets, authorization, revoke } = createTest(() => identityRead.promise);
    const publishing = widgets.publish(authorization, publication);
    revoke();
    identityRead.resolve();
    await expect(publishing).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(domain.getTranscriptSnapshot('session-1')).toEqual([]);
  });

  it('rejects a publication when its identity read crosses provider rollover', async () => {
    const identityRead = Promise.withResolvers<void>();
    const { domain, widgets, authorization, restart, changeProviderIdentity } = createTest(
      () => identityRead.promise
    );
    const publishing = widgets.publish(authorization, publication);
    changeProviderIdentity();
    domain.resetProviderHistory('session-1', 'provider-2');
    identityRead.resolve();

    await expect(publishing).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(domain.getTranscriptSnapshot('session-1')).toEqual([]);

    changeProviderIdentity('provider-1');
    const restarted = restart();
    await restarted.widgets.hydrate('session-1');
    expect(restarted.domain.getTranscriptSnapshot('session-1')).toEqual([]);
  });

  it('drops the retired sidecar after loading the replacement provider conversation', async () => {
    const { widgets, authorization, restart, changeProviderIdentity, storedFiles } = createTest();
    await widgets.publish(authorization, publication);
    changeProviderIdentity();
    const restarted = restart();
    await restarted.widgets.hydrate('session-1');
    expect(restarted.domain.getTranscriptSnapshot('session-1')).toEqual([]);
    expect(storedFiles()).toEqual([]);
  });

  it('removes its sidecar and revokes its grant at permanent session deletion', async () => {
    const { domain, widgets, authorization, storedFiles } = createTest();
    await widgets.publish(authorization, publication);
    expect(storedFiles()).toHaveLength(1);

    domain.clearSession('session-1', { permanentlyDeleted: true });

    expect(storedFiles()).toEqual([]);
    await expect(widgets.publish(authorization, publication)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('does not hydrate a stale identity read that crosses provider rollover', async () => {
    const identityRead = Promise.withResolvers<void>();
    let holdRead = false;
    const { domain, widgets, authorization, changeProviderIdentity } = createTest(() =>
      holdRead ? identityRead.promise : Promise.resolve()
    );
    await widgets.publish(authorization, publication);

    holdRead = true;
    const hydrating = widgets.hydrate('session-1');
    changeProviderIdentity();
    domain.resetProviderHistory('session-1', 'provider-2');
    identityRead.resolve();
    await hydrating;

    expect(domain.getTranscriptSnapshot('session-1')).toEqual([]);
  });
});
