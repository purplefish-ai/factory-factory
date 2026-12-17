import { homedir } from 'node:os';
import { basename } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { consumeDataOwnerHandoff, expandEnvVars, getDatabasePath } from './env';

const ORIGINAL_ENV = { ...process.env };

describe('expandEnvVars', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('expands both braced and unbraced variables', () => {
    process.env.HOME = '/tmp/home';
    const bracedHomeToken = '$' + '{HOME}/data';

    expect(expandEnvVars('$HOME/data')).toBe('/tmp/home/data');
    expect(expandEnvVars(bracedHomeToken)).toBe('/tmp/home/data');
  });

  it('does not partially expand variables that start with USER', () => {
    process.env.USER = 'alice';
    process.env.USER_DATA = '/tmp/user-data';
    Reflect.deleteProperty(process.env, 'USER_OTHER');

    expect(expandEnvVars('$USER_DATA')).toBe('/tmp/user-data');
    expect(expandEnvVars('$USER_OTHER')).toBe('$USER_OTHER');
  });

  it('keeps stray closing braces as literal characters', () => {
    process.env.TEST_VAR = '/tmp/value';

    expect(expandEnvVars('$TEST_VAR}')).toBe('/tmp/value}');
    expect(expandEnvVars('$MISSING_VAR}')).toBe('$MISSING_VAR}');
  });

  it('does not recursively expand env values', () => {
    process.env.A = '$HOME';
    process.env.HOME = '/tmp/home';

    expect(expandEnvVars('$A')).toBe('$HOME');
  });

  it('preserves dollar sequences in replacement values', () => {
    process.env.USER = '$&-$1-$$';

    expect(expandEnvVars('$USER')).toBe('$&-$1-$$');
  });

  it('falls back to homedir username when USER is unset', () => {
    Reflect.deleteProperty(process.env, 'USER');
    const bracedUserToken = '$' + '{USER}';

    expect(expandEnvVars('$USER')).toBe(basename(homedir()) || 'user');
    expect(expandEnvVars(bracedUserToken)).toBe(basename(homedir()) || 'user');
  });
});

describe('getDatabasePath', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('expands BASE_DIR before DATABASE_PATH', () => {
    process.env.USER = 'testuser';
    process.env.BASE_DIR = '/Users/$USER/factory-factory';
    process.env.DATABASE_PATH = '$BASE_DIR/data.db';

    expect(getDatabasePath()).toBe('/Users/testuser/factory-factory/data.db');
    expect(process.env.BASE_DIR).toBe('/Users/$USER/factory-factory');
    expect(process.env.DATABASE_PATH).toBe('$BASE_DIR/data.db');
  });
});

describe('consumeDataOwnerHandoff', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it('returns a handoff credential exactly once and removes it from the environment', () => {
    process.env.FF_DATA_OWNER = 'handoff-token';
    expect(consumeDataOwnerHandoff()).toBe('handoff-token');
    expect(process.env).not.toHaveProperty('FF_DATA_OWNER');
    expect(consumeDataOwnerHandoff()).toBeUndefined();
  });

  it('treats an empty credential as a standalone launch and consumes it', () => {
    process.env.FF_DATA_OWNER = '';
    expect(consumeDataOwnerHandoff()).toBeUndefined();
    expect(process.env.FF_DATA_OWNER).toBeUndefined();
  });
});
