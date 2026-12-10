import { spawn } from 'node:child_process';
import { Readable, Writable } from 'node:stream';
import { getCurrentProcessEnv } from '@/backend/services/logger.service';
import { verifyClaudeSessionAccount } from './acp-claude-account';
import { type AcpClientCallbacks, createAcpConnection } from './acp-connection';
import {
  createAcpSpawnError,
  resolveProviderAcpSpawnCommand,
  terminateCatalogProcess,
  validateAcpWorkingDir,
  withTimeout,
} from './acp-runtime-spawn';
import { ndJsonStream, PROTOCOL_VERSION } from './acp-sdk-values';
import type { AcpClientOptions, AcpProvider } from './types';

type DiscoveryInput = {
  provider: AcpProvider;
  cwd: string;
  codexAccountContext?: AcpClientOptions['codexAccountContext'];
  claudeAccountContext?: AcpClientOptions['claudeAccountContext'];
  sessionUpdate?: AcpClientCallbacks['sessionUpdate'];
};

type DiscoveryOperation<T> = (
  connection: ReturnType<typeof createAcpConnection>,
  capabilities: Record<string, unknown>,
  run: <R>(promise: Promise<R>, description: string) => Promise<R>,
  metadata: unknown
) => Promise<T>;

/** Run one bounded control operation in a connection that never starts a turn. */
export async function withAcpDiscoveryConnection<T>(
  input: DiscoveryInput,
  operation: DiscoveryOperation<T>
): Promise<T> {
  validateAcpWorkingDir(input.cwd);
  const command = resolveProviderAcpSpawnCommand(input.provider);
  const account = input.codexAccountContext ?? input.claudeAccountContext;
  const child = spawn(command.command, command.args, {
    cwd: input.cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...(account?.env ?? getCurrentProcessEnv()),
      BROWSER: 'none',
      ELECTRON_RUN_AS_NODE: '1',
    },
  });
  child.stderr.resume();
  const childClosed = new Promise<void>((resolve) => child.once('close', resolve));
  const failed = new Promise<never>((_resolve, reject) => {
    child.once('error', (error) => reject(createAcpSpawnError(command.commandLabel, error)));
    child.once('close', () => reject(new Error('ACP discovery process closed')));
  });
  void failed.catch(() => undefined);
  const run = <T>(promise: Promise<T>, description: string) =>
    Promise.race([
      withTimeout({ promise, description, timeoutMs: 15_000, cancelOn: failed }),
      failed,
    ]);
  const rejectRequest = () => Promise.reject(new Error('ACP discovery rejects callbacks'));
  let connection: ReturnType<typeof createAcpConnection> | undefined;
  try {
    connection = createAcpConnection(
      {
        sessionUpdate: input.sessionUpdate ?? (() => Promise.resolve()),
        requestPermission: rejectRequest,
        createElicitation: rejectRequest,
      },
      ndJsonStream(
        Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
      )
    );
    const initialized = await run(
      connection.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} }),
      'discovery initialize'
    );
    const profile = input.claudeAccountContext;
    if (profile && profile.accountId !== null) {
      await run(
        verifyClaudeSessionAccount(connection, profile.email),
        'discovery account verification'
      );
      await run(profile.recheckIdentity(), 'discovery identity recheck');
    }
    return await operation(connection, initialized.agentCapabilities ?? {}, run, initialized._meta);
  } finally {
    try {
      await terminateCatalogProcess(child);
    } finally {
      connection?.close();
      await Promise.all([childClosed, connection?.closed]);
    }
  }
}
