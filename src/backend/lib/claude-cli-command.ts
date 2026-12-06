import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { getNodeExecPath } from './node-runtime';

const require = createRequire(import.meta.url);
const AdapterManifestSchema = z.object({
  bin: z.object({ 'claude-agent-acp': z.string().min(1) }),
});

/**
 * The adapter's `claude-agent-acp` bin. Its `exports` map publishes only the
 * package root and `package.json`, so the bin is found through the manifest.
 */
function resolveAdapterEntrypoint(): string {
  const manifestPath = require.resolve('@agentclientprotocol/claude-agent-acp/package.json');
  const manifest = AdapterManifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')));
  return join(dirname(manifestPath), manifest.bin['claude-agent-acp']);
}

/** CLI operations and ACP sessions must use the same managed Claude runtime. */
export function getBundledClaudeCommand(args: string[]): { command: string; args: string[] } {
  const entrypoint = resolveAdapterEntrypoint().replace(/\.asar([/\\])/g, '.asar.unpacked$1');
  return { command: getNodeExecPath(), args: [entrypoint, '--cli', ...args] };
}

/** Windows must own the native CLI so launcher exit cannot orphan it. */
export function getOwnedClaudeCommand(
  args: string[],
  env: NodeJS.ProcessEnv
): { command: string; args: string[] } {
  if (process.platform !== 'win32') {
    return getBundledClaudeCommand(args);
  }
  if (env.CLAUDE_CODE_EXECUTABLE) {
    return { command: env.CLAUDE_CODE_EXECUTABLE, args };
  }
  const adapter = require.resolve('@agentclientprotocol/claude-agent-acp/package.json');
  const sdk = createRequire(adapter).resolve('@anthropic-ai/claude-agent-sdk');
  const command = createRequire(sdk)
    .resolve(`@anthropic-ai/claude-agent-sdk-win32-${process.arch}/claude.exe`)
    .replace(/\.asar([/\\])/g, '.asar.unpacked$1');
  return { command, args };
}
