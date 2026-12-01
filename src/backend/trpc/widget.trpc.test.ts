import type { Request } from 'express';
import { describe, expect, it, vi } from 'vitest';
import type { AppContext } from '@/backend/app-context';
import {
  A2UI_BASIC_CATALOG_ID,
  type WidgetPublication,
} from '@/shared/acp-protocol/protocol/widget-surface';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import { createContext } from './trpc';
import { widgetRouter } from './widget.trpc';

const authorization = 'Bearer widget-capability';
const publication = {
  publicationId: 'test-summary',
  fallback: 'Tests passed',
  surface: {
    version: '1.0',
    createSurface: {
      surfaceId: 'test-summary',
      catalogId: A2UI_BASIC_CATALOG_ID,
      components: [{ id: 'root', component: 'Text', text: 'Tests passed' }],
    },
  },
} satisfies WidgetPublication;

function fixture({
  enableWidgets = true,
  ip = '127.0.0.1',
  forwardedFor,
}: { enableWidgets?: boolean; ip?: string; forwardedFor?: string } = {}) {
  const publish = vi.fn().mockResolvedValue(undefined);
  const appContext = unsafeCoerce<AppContext>({
    services: {
      configService: {
        getCorsConfig: () => ({ allowedOrigins: [], trustedLocalCidrs: [] }),
        getBackendHost: () => 'localhost',
      },
      widgetSpike: enableWidgets ? { publish } : undefined,
    },
  });
  const req = unsafeCoerce<Request>({
    ip,
    socket: { localPort: 3001 },
    headers: {
      authorization,
      host: 'localhost:3001',
      'x-forwarded-for': forwardedFor,
    },
  });
  return { api: widgetRouter.createCaller(createContext(appContext)({ req })), publish };
}

describe('widget publication route', () => {
  it('forwards the capability and validated publication for a trusted local request', async () => {
    const { api, publish } = fixture();

    await expect(api.publish({ ...publication, fallback: '  Tests passed  ' })).resolves.toEqual({
      published: true,
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith(authorization, publication);
  });

  it('returns not found when widget publication is disabled', async () => {
    const { api } = fixture({ enableWidgets: false });

    await expect(api.publish(publication)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([
    { name: 'a remote client', options: { ip: '192.0.2.2' } },
    { name: 'an untrusted forwarder', options: { forwardedFor: '192.0.2.2' } },
  ])('rejects $name before forwarding a widget capability', async ({ options }) => {
    const { api, publish } = fixture(options);

    await expect(api.publish(publication)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(publish).not.toHaveBeenCalled();
  });
});
