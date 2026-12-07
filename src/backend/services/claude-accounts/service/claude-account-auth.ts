import { type ChildProcess, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { ApplicationError } from '@/backend/lib/application-error';
import { getOwnedClaudeCommand } from '@/backend/lib/claude-cli-command';
import { terminateDisposableProcessTree } from '@/backend/lib/owned-process-cleanup';
import { SERVICE_TIMEOUT_MS } from '@/backend/services/constants';
import {
  type ClaudeAuthStatus,
  claudeAuthStatusSchema,
  type ClaudeRuntimeContext,
} from './claude-account-profile';
import { assertClaudeProfileRouting } from './claude-profile-routing';

function unavailable(): ApplicationError {
  return new ApplicationError('PRECONDITION_FAILED', 'Could not verify the Claude Code profile.');
}

export async function readClaudeAuthStatus(
  context: ClaudeRuntimeContext,
  workingDir?: string
): Promise<ClaudeAuthStatus> {
  if (context.accountId !== null) {
    await assertClaudeProfileRouting(context.configDir, workingDir);
  }
  let child: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const command = getOwnedClaudeCommand(['auth', 'status', '--json'], context.env);
    const probe = spawn(command.command, command.args, {
      cwd: workingDir ?? tmpdir(),
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: { ...context.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    child = probe;
    const result = await new Promise<{ output: string; code: number }>((resolve, reject) => {
      let output = '';
      let bytes = 0;
      probe.stdout.setEncoding('utf8');
      probe.stdout.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 16_384) {
          reject(unavailable());
          return;
        }
        output += chunk;
      });
      probe.on('error', () => reject(unavailable()));
      probe.once('close', (code) => {
        if (code === 0 || code === 1) {
          resolve({ output, code });
        } else {
          reject(unavailable());
        }
      });
      timer = setTimeout(() => reject(unavailable()), SERVICE_TIMEOUT_MS.claudeCliAuthCheck);
    });
    const status = claudeAuthStatusSchema.parse(JSON.parse(result.output));
    if (status.loggedIn !== (result.code === 0)) {
      throw unavailable();
    }
    return status;
  } catch {
    throw unavailable();
  } finally {
    clearTimeout(timer);
    if (child) {
      await terminateDisposableProcessTree(child).catch(() => {
        throw unavailable();
      });
    }
  }
}
