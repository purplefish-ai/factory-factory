import { describe, expect, it } from 'vitest';
import { buildUserProcessEnv } from '@/backend/lib/user-process-env';
import { buildServerStartupEnv } from './server-startup';

const params = { databasePath: '/tmp/factory.db', requestedPort: 3001, frontendDist: '/app/dist' };
const tailscale = { origin: 'https://mac.tail123.ts.net', httpsPort: 443 };

describe('buildServerStartupEnv', () => {
  it.each([
    ['without Tailscale', params],
    ['with Tailscale', { ...params, tailscale }],
  ])('sets only variables user processes omit %s', (_label, startup) => {
    const env = buildServerStartupEnv(startup, {});

    expect(Object.keys(env).length).toBeGreaterThan(0);
    expect(
      buildUserProcessEnv(env),
      'Add these launcher variables to FACTORY_RUNTIME_ENV_KEYS (src/backend/lib/user-process-env.ts)'
    ).toEqual({});
  });

  it('keeps port sharing and proxy trust off without Tailscale', () => {
    expect(
      buildServerStartupEnv(params, { TRUST_PROXY_HEADERS: 'true', PATH: '/usr/bin' })
    ).toEqual({
      PATH: '/usr/bin',
      NODE_ENV: 'production',
      DATABASE_PATH: '/tmp/factory.db',
      BACKEND_PORT: '3001',
      BACKEND_HOST: '127.0.0.1',
      TRUST_PROXY_HEADERS: 'false',
      DISABLE_CORS_CHECKS: 'false',
      FF_TAILSCALE_ORIGIN: '',
      FF_TAILSCALE_HTTPS_PORT: '',
      FF_EMIT_BACKEND_PORT: '1',
      FF_RUN_SCRIPT_PROXY_ENABLED: '1',
      FRONTEND_STATIC_PATH: '/app/dist',
    });
  });

  it('trusts the Tailscale proxy and its origin with Tailscale', () => {
    expect(buildServerStartupEnv({ ...params, tailscale }, {})).toMatchObject({
      TRUST_PROXY_HEADERS: 'true',
      CORS_ALLOWED_ORIGINS: 'https://mac.tail123.ts.net',
      FF_TAILSCALE_ORIGIN: 'https://mac.tail123.ts.net',
      FF_TAILSCALE_HTTPS_PORT: '443',
      FF_RUN_SCRIPT_PROXY_ENABLED: '0',
    });
  });
});
