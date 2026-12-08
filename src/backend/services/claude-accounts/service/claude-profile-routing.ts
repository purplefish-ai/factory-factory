import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';
import { isClaudeRoutingOverride } from './claude-account-profile';

const authSettings = z.object({
  apiKeyHelper: z.unknown().optional(),
  env: z.record(z.string(), z.unknown()).optional(),
});

async function hasRoutingOverride(path: string): Promise<boolean> {
  try {
    const settings = authSettings.parse(JSON.parse(await readFile(path, 'utf8')));
    return (
      Boolean(settings.apiKeyHelper) ||
      Object.keys(settings.env ?? {}).some(isClaudeRoutingOverride)
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    // JSON parser diagnostics can quote settings values, including credentials.
    const cause =
      error instanceof SyntaxError
        ? new SyntaxError(`Invalid JSON in Claude settings: ${path}`)
        : error instanceof z.ZodError
          ? new Error(`Invalid authentication or environment settings: ${path}`)
          : error;
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'Claude profile authentication settings could not be verified.',
      { cause }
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
