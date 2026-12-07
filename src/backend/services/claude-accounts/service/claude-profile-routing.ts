import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';

const authSettings = z.object({
  apiKeyHelper: z.unknown().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
});

// Settings may affect both authentication and routing without changing auth status.
const authenticationOverride =
  /^(ANTHROPIC_(API_KEY|AUTH_TOKEN|BASE_URL|PROFILE|CUSTOM_HEADERS)|CLAUDE_(CONFIG_DIR|SECURESTORAGE_CONFIG_DIR|CODE_OAUTH_TOKEN(_FILE_DESCRIPTOR)?|CODE_API_KEY_FILE_DESCRIPTOR))$/i;
const providerOverride = /^CLAUDE_CODE_(USE_|.*BASE_URL)/i;

async function hasRoutingOverride(path: string): Promise<boolean> {
  try {
    const settings = authSettings.parse(JSON.parse(await readFile(path, 'utf8')));
    return (
      Boolean(settings.apiKeyHelper) ||
      Object.keys(settings.env ?? {}).some(
        (key) => authenticationOverride.test(key) || providerOverride.test(key)
      )
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Claude profile authentication settings could not be verified.'
    );
  }
}

/** Examine known local sources without modifying settings or executing a credential helper. */
export async function assertClaudeProfileRouting(
  configDir: string,
  workingDir?: string
): Promise<void> {
  const files = [join(configDir, 'settings.json')];
  if (workingDir) {
    files.push(
      join(workingDir, '.claude', 'settings.json'),
      join(workingDir, '.claude', 'settings.local.json')
    );
  }
  if ((await Promise.all(files.map(hasRoutingOverride))).some(Boolean)) {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Claude profile settings override authentication or routing. Use Native default or remove the override.'
    );
  }
}
