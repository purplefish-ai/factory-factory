import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { chmod, copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { getBundledCodexCommand } from '@/backend/lib/codex-cli-command';

const fakePath = fileURLToPath(new URL('./fake-codex-app-server.mjs', import.meta.url));
const threadId = '11111111-1111-4111-8111-111111111111';
const cwd = '/sandbox/project';
const messageSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.unknown().optional(),
});
type Message = z.infer<typeof messageSchema>;

const validScenarios =
  'echo, workspace-pr, tool-call, permission-request, async-question, error, retry-recover, retry-fail, hook-activity, slow-stream, gated-stream';

const children: ChildProcessWithoutNullStreams[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporary() {
  const directory = mkdtempSync(join(tmpdir(), 'ff-fake-codex-'));
  directories.push(directory);
  return directory;
}

// Longer than any test here: a stop test can only time out, never see the next chunk.
const neverMs = '60000';

function startFake(scenario?: string, extraEnv: Record<string, string> = {}, args: string[] = []) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '', ...extraEnv };
  if (scenario !== undefined) {
    env.FF_SANDBOX_SCENARIO = scenario;
  }
  const child = spawn(process.execPath, [fakePath, ...args], { env });
  children.push(child);
  return child;
}

/**
 * Sends one prompt and returns every message the fake writes until the turn completes.
 * Server requests are answered with `decision`, and stay in the returned list. The first
 * message with the method `interruptOn` is followed by `turn/interrupt` instead of an answer.
 */
async function playPrompt(
  child: ChildProcessWithoutNullStreams,
  {
    decision = 'accept',
    interruptOn,
    text = 'Hello sandbox',
    thread = threadId,
    onMessage,
  }: {
    decision?: string;
    interruptOn?: string;
    text?: string;
    thread?: string;
    onMessage?: (message: Message, messages: Message[]) => void;
  } = {}
) {
  let interrupted = false;
  const messages: Message[] = [];
  const lines = createInterface({ input: child.stdout });
  const done = new Promise<void>((resolve) => {
    lines.on('line', (line) => {
      const message = messageSchema.parse(JSON.parse(line));
      messages.push(message);
      onMessage?.(message, messages);
      if (!interrupted && message.method !== undefined && message.method === interruptOn) {
        interrupted = true;
        const params = { threadId: thread, turnId };
        const interrupt = { id: 8, method: 'turn/interrupt', params };
        child.stdin.write(`${JSON.stringify(interrupt)}\n`);
      } else if (message.method !== undefined && message.id !== undefined) {
        child.stdin.write(`${JSON.stringify({ id: message.id, result: { decision } })}\n`);
      }
      if (message.method === 'turn/completed') {
        resolve();
      }
    });
  });
  child.stdin.write(
    `${JSON.stringify({
      id: 7,
      method: 'turn/start',
      params: {
        threadId: thread,
        cwd,
        input: [{ type: 'text', text, text_elements: [] }],
      },
    })}\n`
  );
  await done;
  lines.close();
  return messages;
}

const turnId = 'turn-7';
const turnStartResponse = { id: 7, result: { turn: { id: turnId, status: 'inProgress' } } };
const turnStarted = { method: 'turn/started', params: { threadId, turn: { id: turnId } } };
const turnCompleted = (status: string) => ({
  method: 'turn/completed',
  params: { threadId, turn: { id: turnId, status } },
});
const message = (id: string, text: string, deltas: string[]) => [
  {
    method: 'item/started',
    params: { threadId, turnId, item: { type: 'agentMessage', id, text: '' } },
  },
  ...deltas.map((delta) => ({
    method: 'item/agentMessage/delta',
    params: { threadId, turnId, itemId: id, delta },
  })),
  {
    method: 'item/completed',
    params: { threadId, turnId, item: { type: 'agentMessage', id, text } },
  },
];

describe('fake Codex app-server scenarios', () => {
  it('keeps the contract reply when FF_SANDBOX_SCENARIO is unset', async () => {
    expect(await playPrompt(startFake())).toMatchObject([
      turnStartResponse,
      ...message('message', 'Synthetic response', ['Synthetic response']),
      turnCompleted('completed'),
    ]);
  });

  it('echo replies with the prompt text', async () => {
    expect(await playPrompt(startFake('echo'))).toMatchObject([
      turnStartResponse,
      turnStarted,
      ...message('message-1', 'Hello sandbox', ['Hello sandbox']),
      turnCompleted('completed'),
    ]);
  });

  it('tool-call runs one command with fixed output, then replies', async () => {
    const readme = 'Scripted README.md contents from the fake provider.\n';
    const commandItem = {
      type: 'commandExecution',
      id: 'tool-call-command',
      command: 'cat README.md',
      cwd,
      commandActions: [{ type: 'unknown', command: 'cat README.md' }],
    };
    expect(await playPrompt(startFake('tool-call'))).toMatchObject([
      turnStartResponse,
      turnStarted,
      {
        method: 'item/started',
        params: { threadId, turnId, item: { ...commandItem, status: 'inProgress' } },
      },
      {
        method: 'item/commandExecution/outputDelta',
        params: { threadId, turnId, itemId: 'tool-call-command', delta: readme },
      },
      {
        method: 'item/completed',
        params: {
          threadId,
          turnId,
          item: { ...commandItem, status: 'completed', aggregatedOutput: readme, exitCode: 0 },
        },
      },
      ...message('message-1', 'I ran cat README.md; it printed one line of scripted text.', [
        'I ran cat README.md; it printed one line of scripted text.',
      ]),
      turnCompleted('completed'),
    ]);
  });

  const command = 'echo "Hello from the sandbox"';
  const approvalRequest = {
    id: 'fake-server-request-1',
    method: 'item/commandExecution/requestApproval',
    params: {
      kind: 'command',
      threadId,
      turnId,
      itemId: 'approval-command',
      command,
      cwd,
      commandActions: [{ type: 'unknown', command }],
    },
  };

  it('permission-request runs the command once it is approved', async () => {
    const commandItem = { type: 'commandExecution', id: 'approval-command', command, cwd };
    expect(await playPrompt(startFake('permission-request'), { decision: 'accept' })).toMatchObject(
      [
        turnStartResponse,
        turnStarted,
        approvalRequest,
        {
          method: 'item/started',
          params: { threadId, turnId, item: { ...commandItem, status: 'inProgress' } },
        },
        {
          method: 'item/commandExecution/outputDelta',
          params: {
            threadId,
            turnId,
            itemId: 'approval-command',
            delta: 'Hello from the sandbox\n',
          },
        },
        {
          method: 'item/completed',
          params: {
            threadId,
            turnId,
            item: { ...commandItem, status: 'completed', exitCode: 0 },
          },
        },
        ...message('message-1', 'You approved the command, so I ran it.', [
          'You approved the command, so I ran it.',
        ]),
        turnCompleted('completed'),
      ]
    );
  });

  it('permission-request skips the command once it is declined', async () => {
    expect(
      await playPrompt(startFake('permission-request'), { decision: 'decline' })
    ).toMatchObject([
      turnStartResponse,
      turnStarted,
      approvalRequest,
      ...message('message-1', 'You declined the command, so I did not run it.', [
        'You declined the command, so I did not run it.',
      ]),
      turnCompleted('completed'),
    ]);
  });

  it('error fails the turn with a visible error', async () => {
    const error = {
      message: 'Sandbox scenario error: the fake provider failed this turn on purpose.',
      codexErrorInfo: null,
    };
    expect(await playPrompt(startFake('error'))).toMatchObject([
      turnStartResponse,
      turnStarted,
      { method: 'error', params: { threadId, turnId, willRetry: false, error } },
      {
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'failed', error } },
      },
    ]);
  });

  const chunks = ['Streaming ', 'this ', 'reply ', 'one ', 'chunk ', 'at ', 'a ', 'time.'];
  const slowStream = [
    turnStartResponse,
    turnStarted,
    ...message('message-1', chunks.join(''), chunks),
    turnCompleted('completed'),
  ];

  it('slow-stream sends one reply in several deltas with the default delay', async () => {
    expect(await playPrompt(startFake('slow-stream'))).toMatchObject(slowStream);
  }, 10_000);

  // At the 400 ms default every gap between deltas is at least 400 ms. Load
  // only lengthens gaps, so the shortest of the seven stays far below that at
  // 5 ms. The test budget covers starting the process, which has no fixed
  // duration (up to 2 s at load 500).
  it('slow-stream uses FF_SANDBOX_CHUNK_DELAY_MS between deltas', async () => {
    const child = startFake('slow-stream', { FF_SANDBOX_CHUNK_DELAY_MS: '5' });
    const lines = createInterface({ input: child.stdout });
    const deltas: number[] = [];
    lines.on('line', (line) => {
      if (messageSchema.parse(JSON.parse(line)).method === 'item/agentMessage/delta') {
        deltas.push(performance.now());
      }
    });
    expect(await playPrompt(child)).toMatchObject(slowStream);
    lines.close();
    const gaps = deltas.slice(1).map((time, index) => time - (deltas[index] ?? time));
    expect(gaps).toHaveLength(chunks.length - 1);
    expect(Math.min(...gaps)).toBeLessThan(200);
  }, 30_000);

  it.each(['0', '-1', 'abc', ''])('rejects FF_SANDBOX_CHUNK_DELAY_MS %j', async (value) => {
    const child = startFake('slow-stream', { FF_SANDBOX_CHUNK_DELAY_MS: value });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const [code] = await once(child, 'close');
    expect(code).toBe(2);
    expect(stderr).toBe(
      `Invalid FF_SANDBOX_CHUNK_DELAY_MS "${value}": expected a positive whole number of milliseconds.\n`
    );
  });

  it('exits once stdin closes while a long chunk delay is pending', async () => {
    const child = startFake('slow-stream', { FF_SANDBOX_CHUNK_DELAY_MS: neverMs });
    const lines = createInterface({ input: child.stdout });
    const firstDelta = new Promise<void>((resolve) => {
      lines.on('line', (line) => {
        if (messageSchema.parse(JSON.parse(line)).method === 'item/agentMessage/delta') {
          resolve();
        }
      });
    });
    child.stdin.write(`${JSON.stringify({ id: 7, method: 'turn/start', params: { threadId } })}\n`);
    await firstDelta;
    const closed = once(child, 'close');
    child.stdin.end();
    expect(await closed).toEqual([0, null]);
  });

  it('slow-stream stops streaming on turn/interrupt, then exits once stdin closes', async () => {
    const [started, delta, completed] = message('message-1', 'Streaming ', ['Streaming ']);
    const child = startFake('slow-stream', { FF_SANDBOX_CHUNK_DELAY_MS: neverMs });
    expect(await playPrompt(child, { interruptOn: 'item/agentMessage/delta' })).toMatchObject([
      turnStartResponse,
      turnStarted,
      started,
      delta,
      { id: 8, result: {} },
      completed,
      turnCompleted('interrupted'),
    ]);
    const closed = once(child, 'close');
    child.stdin.end();
    expect(await closed).toEqual([0, null]);
  });

  it('permission-request cancels its approval and ends on turn/interrupt', async () => {
    expect(
      await playPrompt(startFake('permission-request'), {
        interruptOn: 'item/commandExecution/requestApproval',
      })
    ).toMatchObject([
      turnStartResponse,
      turnStarted,
      approvalRequest,
      { id: 8, result: {} },
      turnCompleted('interrupted'),
    ]);
  });

  it.each(['nope', ''])('exits with the valid scenario names for %j', async (name) => {
    const child = startFake(name);
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const [code] = await once(child, 'close');
    expect(code).toBe(2);
    expect(stderr).toBe(
      `Unknown FF_SANDBOX_SCENARIO "${name}". Valid scenarios: ${validScenarios}\n`
    );
  });
});

describe('fake Codex scenario chosen by the prompt', () => {
  it('plays the scenario a prompt names, over FF_SANDBOX_SCENARIO', async () => {
    const reply = 'I ran cat README.md; it printed one line of scripted text.';
    const messages = await playPrompt(startFake('echo'), { text: 'Go ff-scenario:tool-call now' });
    expect(messages).toMatchObject([
      turnStartResponse,
      turnStarted,
      { method: 'item/started', params: { item: { id: 'tool-call-command' } } },
      { method: 'item/commandExecution/outputDelta' },
      { method: 'item/completed', params: { item: { id: 'tool-call-command' } } },
      ...message('message-1', reply, [reply]),
      turnCompleted('completed'),
    ]);
  });

  it('plays the named scenario with no FF_SANDBOX_SCENARIO, and the contract reply without one', async () => {
    const child = startFake();
    expect(await playPrompt(child, { text: 'ff-scenario:echo' })).toMatchObject([
      turnStartResponse,
      turnStarted,
      ...message('message-1', 'ff-scenario:echo', ['ff-scenario:echo']),
      turnCompleted('completed'),
    ]);
    expect(await playPrompt(child)).toMatchObject([
      turnStartResponse,
      ...message('message', 'Synthetic response', ['Synthetic response']),
      turnCompleted('completed'),
    ]);
  });

  it('fails the turn on an unknown scenario name, naming the valid ones', async () => {
    const error = { message: `Unknown scenario "nope". Valid scenarios: ${validScenarios}` };
    expect(await playPrompt(startFake('echo'), { text: 'ff-scenario:nope' })).toMatchObject([
      turnStartResponse,
      turnStarted,
      { method: 'error', params: { threadId, turnId, willRetry: false, error } },
      { method: 'turn/completed', params: { turn: { id: turnId, status: 'failed', error } } },
    ]);
  });
});

describe('fake Codex gated stream', () => {
  const gated = (gate: string) => [
    turnStartResponse,
    turnStarted,
    ...message('message-1', `Waiting at gate ${gate}. Gate ${gate} released.`, [
      `Waiting at gate ${gate}. `,
      `Gate ${gate} released.`,
    ]),
    turnCompleted('completed'),
  ];

  it('holds the rest of its reply until the gate file appears, then deletes the file', async () => {
    const gateDir = temporary();
    const gate = join(gateDir, 'first');
    let deltas = 0;
    let deltasBeforeRelease = 0;
    const messages = await playPrompt(startFake(undefined, { FF_SANDBOX_GATE_DIR: gateDir }), {
      text: 'ff-scenario:gated-stream:first',
      onMessage: (received) => {
        if (received.method !== 'item/agentMessage/delta' || ++deltas > 1) {
          return;
        }
        // Several polls of the gate pass with no file: the reply must still be held.
        setTimeout(() => {
          deltasBeforeRelease = deltas;
          writeFileSync(gate, '');
        }, 400);
      },
    });
    expect(deltasBeforeRelease).toBe(1);
    expect(messages).toMatchObject(gated('first'));
    expect(existsSync(gate)).toBe(false);
  });

  it('passes a gate whose file was created before the turn reached it', async () => {
    const gateDir = temporary();
    writeFileSync(join(gateDir, 'early'), '');
    const child = startFake('echo', { FF_SANDBOX_GATE_DIR: gateDir });
    expect(await playPrompt(child, { text: 'ff-scenario:gated-stream:early' })).toMatchObject(
      gated('early')
    );
    expect(existsSync(join(gateDir, 'early'))).toBe(false);
  });

  it('stops waiting on turn/interrupt', async () => {
    const child = startFake(undefined, { FF_SANDBOX_GATE_DIR: temporary() });
    const [started, delta, completed] = message('message-1', 'Waiting at gate never. ', [
      'Waiting at gate never. ',
    ]);
    expect(
      await playPrompt(child, {
        text: 'ff-scenario:gated-stream:never',
        interruptOn: 'item/agentMessage/delta',
      })
    ).toMatchObject([
      turnStartResponse,
      turnStarted,
      started,
      delta,
      { id: 8, result: {} },
      completed,
      turnCompleted('interrupted'),
    ]);
  });

  it.each([
    ['ff-scenario:gated-stream', {}, 'gated-stream needs a gate name'],
    ['ff-scenario:gated-stream:g', {}, 'gated-stream needs FF_SANDBOX_GATE_DIR'],
  ])('fails %j without what it needs', async (text, env, reason) => {
    const messages = await playPrompt(startFake(undefined, env), { text });
    expect(messages.at(-1)).toMatchObject({
      method: 'turn/completed',
      params: { turn: { status: 'failed', error: { message: expect.stringContaining(reason) } } },
    });
  });
});

/** Sends one request and resolves with its response. */
function call(child: ChildProcessWithoutNullStreams, id: number, method: string, params: object) {
  const lines = createInterface({ input: child.stdout });
  return new Promise<Message & { error?: { message: string } }>((resolve) => {
    lines.on('line', (line) => {
      const parsed = z
        .object({ id: z.number().optional(), error: z.object({ message: z.string() }).optional() })
        .passthrough()
        .parse(JSON.parse(line));
      if (parsed.id === id) {
        lines.close();
        resolve(parsed);
      }
    });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
}

describe('fake Codex threads and rollout files', () => {
  const threadSchema = z.object({
    thread: z.object({ id: z.string(), turns: z.array(z.unknown()) }),
  });
  const uuidV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('returns an empty page when the adapter lists background terminals', async () => {
    const fake = startFake();
    const started = await call(fake, 1, 'thread/start', { cwd });
    const threadId = threadSchema.parse(started.result).thread.id;
    const response = await call(fake, 2, 'thread/backgroundTerminals/list', {
      threadId,
      cursor: null,
    });
    expect(response.result).toEqual({ data: [], nextCursor: null });
  });

  it('replays a recorded command with its output in a new process', async () => {
    const env = { CODEX_HOME: temporary() };
    const first = startFake(undefined, env);
    const started = await call(first, 1, 'thread/start', { cwd });
    const thread = threadSchema.parse(started.result).thread.id;
    await playPrompt(first, { thread, text: 'ff-scenario:tool-call' });
    const read = await call(startFake(undefined, env), 1, 'thread/read', {
      threadId: thread,
      includeTurns: true,
    });
    expect(threadSchema.parse(read.result).thread.turns).toMatchObject([
      {
        items: [
          { type: 'userMessage' },
          {
            type: 'commandExecution',
            id: 'tool-call-command',
            command: 'cat README.md',
            cwd,
            status: 'completed',
            aggregatedOutput: 'Scripted README.md contents from the fake provider.\n',
            exitCode: 0,
          },
          { type: 'agentMessage' },
        ],
      },
    ]);
  });

  it('issues a UUIDv7 id per thread and records a prompted one, which a new process resumes', async () => {
    const codexHome = temporary();
    const env = { CODEX_HOME: codexHome };
    const first = startFake('echo', env);
    const start = async (id: number) =>
      threadSchema.parse((await call(first, id, 'thread/start', { cwd })).result).thread.id;
    const [prompted, idle] = [await start(1), await start(2)];
    expect(prompted).toMatch(uuidV7);
    expect(idle).toMatch(uuidV7);
    expect(idle).not.toBe(prompted);
    const echo = await playPrompt(first, { thread: prompted, text: 'Remember this' });
    expect(echo.at(-1)).toMatchObject({ method: 'turn/completed' });

    const [rollout, ...others] = readdirSync(join(codexHome, 'sessions'), { recursive: true })
      .map(String)
      .filter((name) => name.endsWith('.jsonl'));
    expect(others).toEqual([]);
    expect(rollout).toMatch(
      new RegExp(
        `^\\d{4}/\\d{2}/\\d{2}/rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-${prompted}\\.jsonl$`
      )
    );

    const second = startFake('echo', env);
    const resumed = await call(second, 1, 'thread/resume', { threadId: prompted });
    expect(threadSchema.parse(resumed.result).thread.id).toBe(prompted);
    const read = await call(second, 2, 'thread/read', { threadId: prompted, includeTurns: true });
    expect(threadSchema.parse(read.result).thread.turns).toMatchObject([
      {
        // Distinct from a later process's `turn-7`: request ids start again in each process.
        id: expect.stringMatching(new RegExp(`^${turnId}-[0-9a-f]{8}$`)),
        status: 'completed',
        items: [
          { type: 'userMessage', content: [{ type: 'text', text: 'Remember this' }] },
          { type: 'agentMessage', text: 'Remember this' },
        ],
      },
    ]);
    // As Codex: a thread that was never prompted has no rollout to resume from.
    expect(await call(second, 3, 'thread/resume', { threadId: idle })).toMatchObject({
      error: { message: `no rollout found for thread id ${idle}` },
    });
  });

  it('counts two identical inputs across a fake provider restart', async () => {
    const env = { CODEX_HOME: temporary() };
    const first = startFake('echo', env);
    const started = await call(first, 1, 'thread/start', { cwd });
    const thread = threadSchema.parse(started.result).thread.id;
    const prompt = { thread, text: 'Repeat this' };
    await playPrompt(first, prompt);
    const closed = once(first, 'close');
    first.stdin.end();
    await closed;

    const sessions = join(env.CODEX_HOME, 'sessions');
    const rollout = readdirSync(sessions, { recursive: true })
      .map(String)
      .find((name) => name.endsWith(`-${thread}.jsonl`));
    const file = join(sessions, z.string().parse(rollout));
    const starts = () =>
      readFileSync(file, 'utf8')
        .trimEnd()
        .split('\n')
        .map((line) => JSON.parse(line))
        .filter(({ type, payload }) => type === 'event_msg' && payload.type === 'task_started')
        .map(({ payload }) => z.string().min(1).parse(payload.turn_id));
    const before = starts();
    expect(before).toHaveLength(1);

    const second = startFake('echo', env);
    const resumed = await call(second, 1, 'thread/resume', { threadId: thread });
    expect(threadSchema.parse(resumed.result).thread.id).toBe(thread);
    const read = await call(second, 2, 'thread/read', { threadId: thread, includeTurns: true });
    expect(threadSchema.parse(read.result).thread.turns).toHaveLength(1);
    expect(starts()).toEqual(before);
    await playPrompt(second, prompt);
    const after = starts();
    expect(after).toHaveLength(2);
    expect(after[0]).toBe(before[0]);
    expect(new Set(after).size).toBe(2);
  });

  it('refuses a turn on a recorded thread that the new process has not resumed', async () => {
    const env = { CODEX_HOME: temporary() };
    const first = startFake('echo', env);
    const thread = threadSchema.parse((await call(first, 1, 'thread/start', { cwd })).result).thread
      .id;
    await playPrompt(first, { thread, text: 'Before the restart' });

    const second = startFake('echo', env);
    const input = [{ type: 'text', text: 'After the restart', text_elements: [] }];
    expect(await call(second, 1, 'turn/start', { threadId: thread, cwd, input })).toMatchObject({
      error: { message: `thread not found: ${thread}` },
    });
    // Reading a thread's history does not load it either.
    const read = await call(second, 2, 'thread/read', { threadId: thread, includeTurns: true });
    expect(read.result).toMatchObject({ thread: { status: { type: 'notLoaded' } } });
    expect(await call(second, 3, 'turn/start', { threadId: thread, cwd, input })).toMatchObject({
      error: { message: `thread not found: ${thread}` },
    });
    const resumed = await call(second, 4, 'thread/resume', { threadId: thread });
    expect(resumed.result).toMatchObject({ thread: { status: { type: 'idle' } } });
    const echo = await playPrompt(second, { thread, text: 'After the restart' });
    expect(echo.at(-1)).toMatchObject({ method: 'turn/completed' });
  });
});

/** Runs the fake to exit with stdin left open, as `execFile` leaves it. */
async function runToExit(child: ChildProcessWithoutNullStreams) {
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const [code] = await once(child, 'close');
  return { code, stdout, stderr };
}

const fakeVersion = 'codex-cli 0.0.0-fake\n';

describe('fake Codex command line', () => {
  it.each([['-V'], ['--version']])('%s prints a version line and exits', async (flag) => {
    expect(await runToExit(startFake('echo', {}, [flag]))).toEqual({
      code: 0,
      stdout: fakeVersion,
      stderr: '',
    });
  });

  it('login status reports a logged-in state and exits', async () => {
    expect(await runToExit(startFake('echo', {}, ['login', 'status']))).toEqual({
      code: 0,
      stdout: '',
      stderr: 'Logged in using ChatGPT\n',
    });
  });

  it.each([
    [['login']],
    [['exec', '--ephemeral', '-']],
    [['--bogus']],
    [['login', 'status', '--json']],
    [['app-server', '--listen', 'stdio://']],
    [['app-server', '-c']],
  ])('refuses %j with one line on stderr instead of waiting on stdin', async (args) => {
    expect(await runToExit(startFake('echo', {}, args))).toEqual({
      code: 2,
      stdout: '',
      stderr: `fake Codex: unsupported arguments: ${args.join(' ')}\n`,
    });
  });

  // The adapter starts sessions with `app-server`, adding `-c hooks=…` when hooks are configured.
  it.each([[['app-server']], [['app-server', '-c', 'hooks={}']]])(
    'plays the scenario as an app-server when started with %j',
    async (args) => {
      expect(await playPrompt(startFake('echo', {}, args))).toMatchObject([
        turnStartResponse,
        turnStarted,
        ...message('message-1', 'Hello sandbox', ['Hello sandbox']),
        turnCompleted('completed'),
      ]);
    }
  );
});

describe('fake Codex behind the bundled adapter', () => {
  const run = promisify(execFile);
  let directory = '';
  afterEach(async () => {
    if (directory) {
      await rm(directory, { recursive: true, force: true });
      directory = '';
    }
  });

  // The application's health check runs these two commands; each must answer, not hang.
  it('answers the health check version and login commands', async () => {
    directory = await mkdtemp(join(tmpdir(), 'ff-fake-codex-cli-'));
    const codexPath = join(directory, 'codex');
    await copyFile(fakePath, codexPath);
    await chmod(codexPath, 0o755);
    const env = {
      PATH: process.env.PATH ?? '',
      CODEX_PATH: codexPath,
      FF_SANDBOX_SCENARIO: 'echo',
    };
    const version = getBundledCodexCommand(['--version']);
    expect(await run(version.command, version.args, { env })).toEqual({
      stdout: fakeVersion,
      stderr: '',
    });
    const login = getBundledCodexCommand(['login', 'status']);
    expect(await run(login.command, login.args, { env })).toEqual({
      stdout: '',
      stderr: 'Logged in using ChatGPT\n',
    });
  }, 30_000);
});
