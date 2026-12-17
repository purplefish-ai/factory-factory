import { describe, expect, it } from 'vitest';
import { buildFactoryRuntimeEnv, buildUserProcessEnv } from './user-process-env';

describe('buildUserProcessEnv', () => {
  it('drops the variables launchers set for Factory Factory and keeps the user env', () => {
    const env = buildUserProcessEnv({
      PATH: '/usr/bin',
      HOME: '/Users/me',
      NODE_ENV: 'production',
      DATABASE_PATH: '/Users/me/factory-factory/data.db',
      MIGRATIONS_PATH: '/Applications/Factory Factory.app/prisma/migrations',
      BACKEND_HOST: '127.0.0.1',
      BACKEND_PORT: '3001',
      FRONTEND_PORT: '3000',
      FRONTEND_STATIC_PATH: '/Applications/Factory Factory.app/dist/client',
      WS_LOGS_PATH: '/Users/me/factory-factory/ws-logs',
      CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
      DISABLE_CORS_CHECKS: 'true',
      TRUST_PROXY_HEADERS: 'true',
      FF_RUN_SCRIPT_PROXY_ENABLED: 'true',
      FF_EMIT_BACKEND_PORT: '1',
      FF_DATA_OWNER: 'private',
      WORKTREE_BASE_DIR: '/worktrees',
      FF_A2UI_SPIKE: '1',
      FF_TAILSCALE_ORIGIN: 'https://mac.tail123.ts.net',
      FF_TAILSCALE_HTTPS_PORT: '443',
    });

    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/Users/me' });
  });

  it("keeps the user's own dotenv settings, which no launcher sets", () => {
    const env = buildUserProcessEnv({ DOTENV_OVERRIDE: 'true', DOTENV_CONFIG_OVERRIDE: 'true' });

    expect(env).toEqual({ DOTENV_OVERRIDE: 'true', DOTENV_CONFIG_OVERRIDE: 'true' });
  });

  it('does not mutate the base environment', () => {
    const base = { NODE_ENV: 'production', PATH: '/usr/bin' };

    buildUserProcessEnv(base);

    expect(base).toEqual({ NODE_ENV: 'production', PATH: '/usr/bin' });
  });
});

describe('buildFactoryRuntimeEnv', () => {
  it('sets the launcher variables over the base environment', () => {
    expect(
      buildFactoryRuntimeEnv({ PATH: '/usr/bin', NODE_ENV: 'test' }, { NODE_ENV: 'production' })
    ).toEqual({
      PATH: '/usr/bin',
      NODE_ENV: 'production',
    });
  });

  it('accepts only variables user processes omit', () => {
    buildFactoryRuntimeEnv(
      {},
      // @ts-expect-error A launcher variable must be listed in FACTORY_RUNTIME_ENV_KEYS.
      { FF_UNLISTED_LAUNCHER_SETTING: '1' }
    );
  });
});
