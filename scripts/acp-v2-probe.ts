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
import {
  resolveProviderAcpSpawnCommand,
  terminateCatalogProcess,
  withTimeout,
} from '@/backend/services/session/service/acp/acp-runtime-spawn';

export function negotiateAcpV2(peer: ClientContext) {
  return peer.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    info: { name: 'factory-factory-acp-v2-probe', version: '0.1.0' },
  });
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
    // A clean profile and explicit environment prevent the probe from reading
    // normal sign-in state. Initialize is the sole RPC sent to a real adapter.
    const child = spawn(command.command, command.args, {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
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
      const result = await withTimeout({
        promise: Promise.race([negotiateAcpV2(connection.agent), spawnFailed]),
        description: 'ACP v2 initialize',
        timeoutMs: 15_000,
      });
      return {
        provider,
        adapter: result.info.name,
        adapterVersion: result.info.version,
        protocolVersion: result.protocolVersion,
        sessionMethods: result.capabilities?.session != null,
      };
    } finally {
      connection?.close();
      await terminateCatalogProcess(child);
      await Promise.all([childClosed, connection?.closed]);
    }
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
