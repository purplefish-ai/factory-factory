import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { ApplicationError } from '@/backend/lib/application-error';

const optionalString = z.string().trim().min(1).nullish();

export const claudeAuthStatusSchema = z.object({
  loggedIn: z.boolean(),
  authMethod: z.string(),
  configDirectory: optionalString,
  projectsDirectory: optionalString,
  apiProvider: optionalString,
  apiKeySource: optionalString,
  email: optionalString,
  orgId: optionalString,
  accountUuid: optionalString,
});

export type ClaudeAuthStatus = z.infer<typeof claudeAuthStatusSchema>;

export interface ClaudeRuntimeContext {
  accountId: string | null;
  configDir: string;
  env: NodeJS.ProcessEnv;
  email?: string | null;
}

export function subscriptionIdentity(status: ClaudeAuthStatus): string | null {
  if (
    !status.loggedIn ||
    status.authMethod !== 'claude.ai' ||
    (status.apiProvider && status.apiProvider !== 'firstParty') ||
    (status.apiKeySource && status.apiKeySource !== 'none') ||
    !status.email ||
    !status.orgId
  ) {
    return null;
  }
  const subject = status.accountUuid
    ? ['uuid', status.accountUuid.toLowerCase()]
    : ['email', status.email.toLowerCase()];
  return createHash('sha256')
    .update(JSON.stringify([...subject, status.orgId]))
    .digest('hex');
}

export function matchesClaudeProfileDirectories(status: ClaudeAuthStatus, configDir: string) {
  return (
    status.configDirectory === configDir &&
    (status.projectsDirectory == null || status.projectsDirectory === join(configDir, 'projects'))
  );
}

export async function canonicalClaudeProfile(path: string): Promise<string> {
  if (!isAbsolute(path)) {
    throw new ApplicationError('INVALID_INPUT', 'Enter an absolute Claude Code config directory.');
  }
  try {
    const canonical = await realpath(path);
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error('Not a directory');
    }
    return canonical;
  } catch {
    throw new ApplicationError(
      'PRECONDITION_FAILED',
      'The Claude profile directory is unavailable.'
    );
  }
}

export function isClaudeRoutingOverride(key: string): boolean {
  return (
    /^(ANTHROPIC_|CLAUDE_CODE_(USE_|.*BASE_URL))/i.test(key) ||
    /^(CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR|CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR)$/i.test(
      key
    )
  );
}

export function scopedClaudeEnvironment(
  env: NodeJS.ProcessEnv,
  configDir: string
): NodeJS.ProcessEnv {
  const scoped = { ...env };
  for (const key of Object.keys(scoped)) {
    if (isClaudeRoutingOverride(key)) {
      delete scoped[key];
    }
  }
  scoped.CLAUDE_CONFIG_DIR = configDir;
  return scoped;
}
