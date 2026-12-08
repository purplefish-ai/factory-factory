import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertClaudeProfileRouting } from './claude-profile-routing';

let directory: string;
let configDir: string;
let workingDir: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ff-claude-routing-'));
  configDir = join(directory, 'profile');
  workingDir = join(directory, 'work');
  await Promise.all([mkdir(configDir), mkdir(join(workingDir, '.claude'), { recursive: true })]);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe('Claude profile routing settings', () => {
  it('accepts ordinary user and local settings and absent project settings', async () => {
    await writeFile(
      join(configDir, 'settings.json'),
      JSON.stringify({
        model: 'sonnet',
        env: { EDITOR: 'vim' },
      })
    );
    await writeFile(
      join(workingDir, '.claude', 'settings.local.json'),
      JSON.stringify({
        permissions: { deny: ['Bash'] },
      })
    );
    await expect(assertClaudeProfileRouting(configDir, workingDir)).resolves.toBeUndefined();
  });

  it.each([
    ['profile', 'settings.json', { apiKeyHelper: 'test helper' }],
    ['workspace', 'settings.json', { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }],
    ['workspace', 'settings.local.json', { env: { ANTHROPIC_BASE_URL: 'https://example.test' } }],
    ['profile', 'settings.json', { env: { ANTHROPIC_AWS_BASE_URL: 'https://example.test' } }],
  ] as const)('rejects routing in %s %s', async (location, name, settings) => {
    const root = location === 'profile' ? configDir : join(workingDir, '.claude');
    await writeFile(join(root, name), JSON.stringify(settings));
    await expect(assertClaudeProfileRouting(configDir, workingDir)).rejects.toThrow(
      'Claude profile settings override authentication or routing'
    );
  });

  it.each([
    ['malformed JSON', 'SECRET_THAT_MUST_NOT_APPEAR_IN_ERRORS'],
    ['invalid environment', '{"env":"invalid"}'],
  ])('rejects %s and preserves a safe diagnostic cause', async (_case, settings) => {
    await writeFile(join(configDir, 'settings.json'), settings);
    await expect(assertClaudeProfileRouting(configDir, workingDir)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
      message: 'Claude profile authentication settings could not be verified.',
      cause: expect.objectContaining({
        message: expect.stringContaining(join(configDir, 'settings.json')),
      }),
    });
    await expect(assertClaudeProfileRouting(configDir, workingDir)).rejects.not.toMatchObject({
      cause: expect.objectContaining({
        message: expect.stringContaining('SECRET_THAT_MUST_NOT_APPEAR_IN_ERRORS'),
      }),
    });
  });
});
