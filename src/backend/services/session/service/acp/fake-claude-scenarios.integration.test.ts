import { readFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';
import type { RequestPermissionRequest, SessionUpdate } from '@/shared/acp-protocol/sdk-types';
import type { SubagentsChangedParams } from '@/shared/acp-protocol/subagents';
import { AcpClientFactory, cleanupFailedAcpClientCreation } from './acp-client-factory';
import { AcpPermissionBridge } from './acp-permission-bridge';
import type { AcpProcessHandle } from './acp-process-handle';
import type { AcpMcpServerConfig } from './types';

// Plays the fake Claude CLI's scenarios through the released Claude ACP adapter and the Claude
// Agent SDK it runs, as the application starts them, and checks what an ACP client receives.

const dirs: string[] = [];
const handles: AcpProcessHandle[] = [];
afterEach(async () => {
  for (const handle of handles.splice(0)) {
    handle.child.stdin?.end();
    // Waits for the fakes the adapter started too, so none still writes to the call log.
    await cleanupFailedAcpClientCreation(handle.child, 'claude-scenario', handle.processGroup);
  }
  for (const dir of dirs.splice(0)) {
    // Windows has no adapter process group to wait for, so a late fake write can still land.
    await rm(dir, {
      recursive: true,
      force: true,
      ...(process.platform === 'win32' ? { maxRetries: 5, retryDelay: 100 } : {}),
    });
  }
});

/** A new directory holding the fake as `claude`; HOME and CLAUDE_CONFIG_DIR live in it. */
async function fakeHome() {
  // The session working directory arrives resolved; macOS temp dirs live under /private.
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ff-claude-scenario-')));
  dirs.push(dir);
  const fake = join(dir, 'claude');
  await copyFile(
    new URL('../../../../testing/fixtures/fake-claude-cli.mjs', import.meta.url),
    fake
  );
  for (const sibling of ['fake-claude-answers.mjs', 'fake-claude-subagents.mjs']) {
    await copyFile(
      new URL(`../../../../testing/fixtures/${sibling}`, import.meta.url),
      join(dir, sibling)
    );
  }
  await chmod(fake, 0o755);
  const home = join(dir, 'home');
  const workingDir = join(dir, 'repo');
  await mkdir(home);
  await mkdir(workingDir);
  return { dir, fake, home, workingDir, log: join(dir, 'claude-calls.log') };
}

/** A text content block. */
const textSchema = z.object({ type: z.literal('text'), text: z.string() });

/** One line of the fake's call log. */
const callSchema = z.object({
  argv: z.array(z.string()).optional(),
  control: z.string().optional(),
  configDir: z.string().optional(),
});

const never = {
  promise: new Promise<never>(() => {
    /* No cancellation during the scenario. */
  }),
  dispose() {
    /* Test signal has no listeners. */
  },
};

/** Starts the adapter on the fake, answering every permission request with `optionId`. */
async function startClient(
  optionId = 'allow-once',
  mcpServers?: AcpMcpServerConfig[],
  env: Record<string, string> = {},
  profile?: string
) {
  const home = await fakeHome();
  const updates: SessionUpdate[] = [];
  const subagentChanges: SubagentsChangedParams['change'][] = [];
  const permissions: RequestPermissionRequest[] = [];
  const bridge = new AcpPermissionBridge();
  const factory = new AcpClientFactory();
  const nativeEnv = {
    PATH: process.env.PATH,
    TMPDIR: tmpdir(),
    TEMP: tmpdir(),
    TMP: tmpdir(),
    HOME: home.home,
    CLAUDE_CONFIG_DIR: join(home.dir, 'claude-config'),
    CLAUDE_CODE_EXECUTABLE: home.fake,
    FF_SANDBOX_CLAUDE_LOG: home.log,
    FF_SANDBOX_SCENARIO: 'echo',
    ...env,
  };
  factory.configureEnvironment({
    childProcessEnvProvider: () => nativeEnv,
  });
  const handle = await factory.createClient({
    sessionId: 'claude-scenario',
    options: {
      provider: 'CLAUDE',
      workingDir: home.workingDir,
      sessionId: 'claude-scenario',
      ...(mcpServers ? { mcpServers } : {}),
      ...(profile
        ? {
            claudeAccountContext: {
              accountId: profile,
              env: { ...nativeEnv, CLAUDE_CONFIG_DIR: join(home.dir, profile) },
              email: `${profile.replace('ff-profile-', '')}@factory-factory.invalid`,
              recheckIdentity: async () => undefined,
            },
          }
        : {}),
    },
    handlers: {
      permissionBridge: bridge,
      onAcpEvent: (_id, event) => {
        if (event.type === 'acp_session_update') {
          updates.push(event.update);
        } else if (event.type === 'acp_subagents_changed') {
          subagentChanges.push(event.change);
        } else if (event.type === 'acp_permission_request') {
          permissions.push(event.params);
          bridge.resolvePermission(event.requestId, optionId);
        }
      },
    },
    metadata: { incarnationId: 'claude-scenario', purpose: 'active', installed: false },
    shutdownSignal: never,
    stopSignal: never,
    shouldDispatchRuntimeError: () => false,
  });
  handles.push(handle);
  return { home, handle, updates, permissions, subagentChanges };
}

/** Starts the adapter on the fake, sends `prompt` and answers a permission with `optionId`. */
async function playScenario(prompt: string, optionId = 'allow-once') {
  const { home, handle, updates, permissions } = await startClient(optionId);
  const response = await handle.connection.prompt({
    sessionId: handle.providerSessionId,
    prompt: [{ type: 'text', text: prompt }],
  });
  const chunks = updates.flatMap((update) =>
    update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
      ? [update.content.text]
      : []
  );
  const calls = readFileSync(home.log, 'utf8')
    .trim()
    .split('\n')
    .map((line) => callSchema.parse(JSON.parse(line)));
  return { response, updates, permissions, reply: chunks.join(''), calls };
}

it('echoes a prompt through the released adapter', async () => {
  const played = await playScenario('Hello from the Claude sandbox');
  expect(played.response.stopReason).toBe('end_turn');
  expect(played.reply).toBe('Hello from the Claude sandbox');
  // The SDK started the fake in stream-json mode, and the adapter probed its sign-in.
  const argvs = played.calls.flatMap((call) => (call.argv ? [call.argv.join(' ')] : []));
  expect(argvs).toContainEqual(expect.stringContaining('--input-format stream-json'));
  expect(argvs).toContain('auth status --json');
}, 30_000);

it('starts concurrent saved profiles through the released adapter', async () => {
  const profiles = ['ff-profile-low', 'ff-profile-high'];
  const started = await Promise.all(
    profiles.map((profile) => startClient('allow-once', undefined, {}, profile))
  );
  await Promise.all(
    started.map(async ({ home, handle }, index) => {
      await expect(
        handle.connection.prompt({
          sessionId: handle.providerSessionId,
          prompt: [{ type: 'text', text: 'Profile-bound prompt' }],
        })
      ).resolves.toMatchObject({ stopReason: 'end_turn' });
      const calls = readFileSync(home.log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => callSchema.parse(JSON.parse(line)));
      expect(calls.length).toBeGreaterThan(0);
      expect(new Set(calls.map((call) => call.configDir))).toEqual(
        new Set([join(home.dir, profiles[index]!)])
      );
    })
  );
}, 30_000);

it('asks before running a command, runs it when allowed and says so', async () => {
  const played = await playScenario('Please ff-scenario:permission-request');
  expect(played.response.stopReason).toBe('end_turn');
  expect(played.permissions).toHaveLength(1);
  expect(played.permissions[0]?.toolCall.rawInput).toMatchObject({
    command: 'echo "Hello from the sandbox"',
  });
  expect(played.reply).toBe('You approved the command, so I ran it.');
  expect(played.updates).toContainEqual(
    expect.objectContaining({ sessionUpdate: 'tool_call_update', status: 'completed' })
  );
}, 30_000);

it('goes on without the command when the user declines it', async () => {
  const played = await playScenario('Please ff-scenario:permission-request', 'reject');
  expect(played.response.stopReason).toBe('end_turn');
  expect(played.permissions).toHaveLength(1);
  expect(played.reply).toBe('You declined the command, so I did not run it.');
}, 30_000);

it('starts a session that carries MCP servers, which the SDK sends over stdin', async () => {
  // Like the workspace MCP server the application gives a session. The fake does not run it.
  const server = { name: 'workspace', command: process.execPath, args: ['--version'], env: {} };
  const { handle } = await startClient('allow-once', [server]);
  const response = await handle.connection.prompt({
    sessionId: handle.providerSessionId,
    prompt: [{ type: 'text', text: 'Hello with tools' }],
  });
  expect(response.stopReason).toBe('end_turn');
}, 30_000);

it('lists a running native subagent without a stop control, then cancels its turn', async () => {
  // The released adapter serves our AIR capabilities (asyncTasks, sessionFailure,
  // loadReplayEnd) its native subagent sessions, but offers no per-child cancellation.
  const { handle } = await startClient();
  const tracker = handle.nativeSessionTracker;
  expect(tracker?.isAvailable()).toBe(true);
  const turn = handle.connection.prompt({
    sessionId: handle.providerSessionId,
    prompt: [{ type: 'text', text: 'Delegate ff-scenario:native-subagent' }],
  });
  await expect
    .poll(() => tracker?.list({ limit: 10 }).subagents, { timeout: 15_000 })
    .toEqual([expect.objectContaining({ status: 'running' })]);
  expect(tracker?.list({ limit: 10 }).subagents[0]?.stopControl).toBeUndefined();
  await handle.connection.cancel({ sessionId: handle.providerSessionId });
  expect((await turn).stopReason).toBe('cancelled');
  await expect
    .poll(() => tracker?.list({ limit: 10 }).subagents[0]?.status, { timeout: 15_000 })
    .not.toBe('running');
}, 30_000);

it('discovers a subagent that works, reports progress and completes', async () => {
  // The sandbox's subagent scenario, held at a gate so that the running child can be read.
  const gates = await realpath(await mkdtemp(join(tmpdir(), 'ff-claude-gates-')));
  dirs.push(gates);
  const { handle, updates, subagentChanges } = await startClient('allow-once', undefined, {
    FF_SANDBOX_CHUNK_DELAY_MS: '20',
    FF_SANDBOX_GATE_DIR: gates,
  });
  const tracker = handle.nativeSessionTracker;
  const turn = handle.connection.prompt({
    sessionId: handle.providerSessionId,
    prompt: [{ type: 'text', text: 'Delegate ff-scenario:subagent-run:child' }],
  });
  const child = () => tracker?.list({ limit: 10 }).subagents[0];
  await expect
    .poll(() => child()?.latestActivity, { timeout: 15_000 })
    .toBe('README.md has one line of scripted text; it describes the seeded project.');
  expect(child()).toMatchObject({ name: 'Summarise the README', status: 'running' });
  await writeFile(join(gates, 'child'), '');
  expect((await turn).stopReason).toBe('end_turn');
  const report = 'README.md says this repository is the sandbox’s seeded project.';
  expect(tracker?.list({ limit: 10 }).subagents).toEqual([
    expect.objectContaining({
      status: 'completed',
      resultPreview: expect.stringContaining(report),
    }),
  ]);
  expect(subagentChanges[0]).toBe('created');
  expect(subagentChanges).toContain('updated');
  expect(subagentChanges.at(-1)).toBe('completed');
  // The child's transcript: its prompt, its replies and its Read call, not the parent's.
  const transcript = tracker?.read({ subagentId: child()?.id ?? '', limit: 10 }).updates ?? [];
  const texts = transcript.flatMap((update) => {
    const content = 'content' in update ? textSchema.safeParse(update.content) : undefined;
    return content?.success ? [content.data.text] : [];
  });
  expect(texts.join('')).toContain('Read README.md and say in one sentence');
  expect(texts.join('')).toContain(report);
  expect(transcript).toContainEqual(
    expect.objectContaining({
      sessionUpdate: 'tool_call',
      title: expect.stringContaining('README'),
    })
  );
  // The parent's own reply follows the Agent call's result.
  const reply = updates.flatMap((update) =>
    update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
      ? [update.content.text]
      : []
  );
  expect(reply.join('')).toBe(`The subagent finished: ${report}`);
}, 30_000);
