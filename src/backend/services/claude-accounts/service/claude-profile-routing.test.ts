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
        env: { EDITOR: 'vim', ANTHROPIC_MODEL: 'claude-sonnet' },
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
  ] as const)('rejects routing in %s %s', async (location, name, settings) => {
    const root = location === 'profile' ? configDir : join(workingDir, '.claude');
    await writeFile(join(root, name), JSON.stringify(settings));
    await expect(assertClaudeProfileRouting(configDir, workingDir)).rejects.toThrow(
      'Claude profile settings override authentication or routing'
    );
  });
});
