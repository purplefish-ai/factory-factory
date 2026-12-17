import type { ToolEvent } from './types';

/**
 * Generate a branch name from workspace context.
 *
 * Kebab-cases the workspace name and optionally prepends a prefix.
 * Result is capped at 60 characters (prefix + slash + name).
 */
export function generateBranchName(context: {
  branchPrefix: string;
  workspaceName: string;
}): string {
  const slug = context.workspaceName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);

  if (!slug) {
    return '';
  }

  if (context.branchPrefix) {
    return `${context.branchPrefix}/${slug}`;
  }
  return slug;
}

export function extractMatchingCommands(
  event: ToolEvent,
  commandRegex: RegExp,
  logger?: { warn(message: string, context: Record<string, unknown>): void }
): string[] {
  function readCommand(key: string): string | undefined {
    if (!(key in event.input)) {
      return undefined;
    }
    const value = event.input[key];
    if (typeof value === 'string') {
      return value;
    }
    logger?.warn(`[Tool Input] ${event.toolName}.${key} has unexpected type`, {
      toolName: event.toolName,
      key,
      actualType: typeof value,
    });
    return undefined;
  }

  return [readCommand('command'), readCommand('cmd'), readCommand('title'), event.toolName].filter(
    (candidate): candidate is string => {
      if (candidate === undefined) {
        return false;
      }

      commandRegex.lastIndex = 0;
      const matches = commandRegex.test(candidate);
      commandRegex.lastIndex = 0;
      return matches;
    }
  );
}
