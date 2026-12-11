// Opt-in handshake probe against a pinned adapter: sends only `initialize`
// from a temporary provider profile, so it checks protocol negotiation and
// nothing beyond it. Run `pnpm exec tsx scripts/acp-v2-probe.ts CLAUDE` (or
// CODEX).
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
// Standalone diagnostic. Keeping the v2 SDK import here keeps the application
// bundle and its v1 SDK boundary independent from this opt-in experiment.
import {
  client,
  type ClientConnection,
  type ClientContext,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
} from '@agentclientprotocol/sdk/experimental/v2';
import { terminateDisposableProcessTree } from '@/backend/lib/owned-process-cleanup';
import {
  resolveProviderAcpSpawnCommand,
  type SpawnCommand,
  withTimeout,
} from '@/backend/services/session/service/acp/acp-runtime-spawn';

export async function negotiateAcpV2(peer: ClientContext) {
  const initialized = await peer.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    info: { name: 'factory-factory-acp-v2-probe', version: '0.1.0' },
  });
  if (initialized.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error('The adapter did not negotiate ACP v2');
  }
  return initialized;
}

export async function probeAcpV2Process({
  command,
  args,
  cwd,
  env,
  initializeTimeoutMs = 15_000,
}: Pick<SpawnCommand, 'command' | 'args'> & {
  cwd: string;
  env: NodeJS.ProcessEnv;
  initializeTimeoutMs?: number;
}) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  child.stderr.resume();
  const childClosed = new Promise<void>((resolve) => child.once('close', resolve));
  const spawnFailed = new Promise<never>((_resolve, reject) => {
    child.once('error', reject);
  });
  let connection: ClientConnection | undefined;
  try {
    connection = client().connect(
      ndJsonStream(
        Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
        Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>
      )
    );
    return await withTimeout({
      promise: Promise.race([negotiateAcpV2(connection.agent), spawnFailed]),
      description: 'ACP v2 initialize',
      timeoutMs: initializeTimeoutMs,
    });
  } finally {
    // Codex shuts down its app-server on stdin EOF. Give it time to exit before
    // signaling the owned group, which can outlive the adapter process.
    child.stdin.end();
    await withTimeout({
      promise: childClosed,
      description: 'ACP probe graceful shutdown',
      timeoutMs: 500,
    }).catch(() => undefined);
    connection?.close();
    await terminateDisposableProcessTree(child);
    await withTimeout({
      promise: Promise.all([childClosed, connection?.closed]),
      description: 'ACP probe process drain',
      timeoutMs: 1000,
    });
  }
}

async function probePinnedAdapter(provider: 'CLAUDE' | 'CODEX') {
  const command = resolveProviderAcpSpawnCommand(provider);
  if (command.args.length === 0) {
    throw new Error('Install the pinned dependencies before running the ACP v2 probe.');
  }
  const root = await mkdtemp(join(tmpdir(), 'ff-acp-v2-probe-'));
  try {
    const codexHome = join(root, 'codex');
    await mkdir(codexHome);
    // The probe uses a fresh profile with no inherited authentication.
    const result = await probeAcpV2Process({
      ...command,
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        USERPROFILE: root,
        CODEX_HOME: codexHome,
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
        XDG_CACHE_HOME: join(root, 'cache'),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        BROWSER: 'none',
        ELECTRON_RUN_AS_NODE: '1',
      },
    });
    return {
      provider,
      adapter: result.info.name,
      adapterVersion: result.info.version,
      protocolVersion: result.protocolVersion,
      advertisesSessionCapability: result.capabilities?.session != null,
    };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

if (import.meta.main) {
  const provider = process.argv[2];
  if (provider === 'CLAUDE' || provider === 'CODEX') {
    try {
      const result = await probePinnedAdapter(provider);
      console.log(JSON.stringify(result));
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  } else {
    console.error('Usage: pnpm exec tsx scripts/acp-v2-probe.ts <CLAUDE|CODEX>');
    process.exitCode = 2;
  }
}
