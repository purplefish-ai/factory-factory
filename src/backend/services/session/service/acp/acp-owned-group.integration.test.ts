import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { acquireDataOwner, type DataOwner } from '@/backend/lib/data-directory-lock';
import { readGroupIdentity } from '@/backend/lib/owned-process-group';
import { agentSessionAccessor } from '@/backend/services/session/resources/agent-session.accessor';
import {
  admit,
  sessionAuthority,
  readSubmission,
} from '@/backend/services/session/resources/human-prompt.accessor';
import { humanDispatchGuard } from '@/backend/services/session/service/dispatch/human-attempt';
import {
  ensureExclusiveRuntime,
  prepareRuntimeOwnership,
  reserveRuntime,
} from '@/backend/services/session/service/lifecycle/runtime-ownership';
import { activePromptAttempts } from '@/backend/services/session/service/store/human-attempt-activity';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { stopOwnedRuntimeGroup } from './acp-owned-group';
import { AcpPromptController } from './acp-prompt-controller';
import { createTestProcessHandle } from './acp-runtime-manager.test-helpers';

it.skipIf(process.platform === 'win32')(
  'terminates a real inherited child group and verifies disappearance',
  async () => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        `
    const {spawn} = require('node:child_process');
    const descendant = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {stdio: 'ignore'});
    descendant.on('spawn', () => process.stdout.write(String(descendant.pid)));
    setTimeout(() => {}, 60000);
  `,
      ],
      { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    try {
      const [output] = await once(child.stdout, 'data');
      const descendantPid = Number(String(output));
      expect(descendantPid).toBeGreaterThan(1);
      expect(process.kill(descendantPid, 0)).toBe(true);
      expect(await stopOwnedRuntimeGroup({ child, ownedProcessGroup: child.pid })).toBe(
        'LOCAL_RUNTIME_GROUP_STOPPED'
      );
      expect(() => process.kill(descendantPid, 0)).toThrow();
      expect(() => process.kill(-child.pid!, 0)).toThrow();
    } finally {
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* Already gone. */
        }
      }
    }
  },
  10_000
);

let db: IntegrationDatabase;
let owner: DataOwner;
let predecessorId: string;
vi.mock('@/backend/db', () => ({
  get prisma() {
    return db.prisma;
  },
}));

function useOwnershipFixture() {
  beforeEach(async () => {
    db = await createIntegrationDatabase();
    const root = join(db.tempDir, 'trees');
    const predecessor = await acquireDataOwner(db.databasePath, root);
    predecessorId = predecessor.id;
    await predecessor.release();
    owner = await acquireDataOwner(db.databasePath, root);
    await db.prisma.project.create({
      data: { id: 'p', slug: 'p', name: 'project', repoPath: db.tempDir, worktreeBasePath: root },
    });
    await db.prisma.workspace.create({ data: { id: 'w', projectId: 'p', name: 'workspace' } });
    await db.prisma.agentSession.create({
      data: { id: 's', workspaceId: 'w', provider: 'CODEX', workflow: 'implement' },
    });
  });
  afterEach(async () => {
    await owner.release();
    await destroyIntegrationDatabase(db);
  });
}

describe('Windows runtime ownership', () => {
  useOwnershipFixture();

  it('launches a clean session, holds its lease until child exit and allows a replacement', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const platform = process.platform;
    const kill = vi.spyOn(process, 'kill');
    try {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const runtime = await prepareRuntimeOwnership(owner);
      expect(await runtime.ensureExclusive('s')).toBe('available');
      const lease = await runtime.reserve('s', 'one');
      await lease.register(child);
      await lease.release();
      expect(await runtime.ensureExclusive('s')).toBe('busy');
      expect(await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).toMatchObject({
        runtimeOwnerId: owner.id,
        runtimeIncarnationId: 'one',
        runtimeGroupId: null,
        runtimeStartedAt: null,
        runtimeBlockReason: null,
        providerProcessPid: null,
      });
      const exited = once(child, 'exit');
      child.stdin.end();
      await exited;
      await vi.waitFor(async () => expect(await runtime.ensureExclusive('s')).toBe('available'));
      const next = await runtime.reserve('s', 'two');
      await lease.release();
      expect(await runtime.ensureExclusive('s')).toBe('busy');
      await next.release();
      expect(await runtime.ensureExclusive('s')).toBe('available');
      expect(kill.mock.calls.some(([pid]) => pid < 0)).toBe(false);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
      kill.mockRestore();
      if (child.exitCode === null) {
        child.kill();
      }
    }
  });

  it('blocks startup over a Windows lease without a witnessed exit', async () => {
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { runtimeOwnerId: owner.id, runtimeIncarnationId: 'prior' },
    });
    expect(await ensureExclusiveRuntime('s', owner, { platform: 'win32', startup: true })).toBe(
      'unverified'
    );
    expect(await ensureExclusiveRuntime('s', owner, { platform: 'win32' })).toBe('unverified');
  });
});

describe.skipIf(process.platform === 'win32')('persistent runtime ownership', () => {
  useOwnershipFixture();

  it('holds every ordinary provider call but allows same-runtime steering of an active turn', async () => {
    const runtime = await prepareRuntimeOwnership(owner);
    await db.prisma.promptAuthority.create({
      data: { sessionId: 's', generation: 'g', hold: 'restore' },
    });
    expect(await runtime.preparePrompt('s', 'runtime', false)).toThrow(/review/);
    await db.prisma.promptAuthority.update({
      where: { sessionId: 's' },
      data: {
        hold: null,
        attempts: {
          create: {
            generation: 'g',
            id: 'turn',
            mode: 'turn',
            digest: 'digest',
            settings: {},
            members: [],
            binding: {},
            runtimeId: 'runtime',
          },
        },
      },
    });
    activePromptAttempts.add('turn');
    try {
      expect(await runtime.preparePrompt('s', 'runtime', false)).toThrow(/review/);
      expect(await runtime.preparePrompt('s', 'other', true)).toThrow(/review/);
      const checkSteer = await runtime.preparePrompt('s', 'runtime', true);
      expect(checkSteer).not.toThrow();
      activePromptAttempts.delete('turn');
      expect(checkSteer).toThrow(/review/);
    } finally {
      activePromptAttempts.delete('turn');
    }
  });

  it('commits the human attempt before provider entry and releases its capacity on receipt', async () => {
    await db.prisma.workspace.update({ where: { id: 'w' }, data: { status: 'READY' } });
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { providerSessionId: 'sess_native' },
    });
    const runtime = await prepareRuntimeOwnership(owner);
    const { generation } = await sessionAuthority(db.prisma, 's');
    const settings = {
      selectedModel: null,
      reasoningEffort: null,
      thinkingEnabled: false,
      planModeEnabled: false,
    };
    const message = { id: 'human', settings, text: 'input', timestamp: new Date().toISOString() };
    expect(await admit(db.prisma, { sessionId: 's', generation, message })).toBe('inserted');
    const key = { sessionId: 's', messageId: 'human' };
    const queued = await readSubmission(db.prisma, key);
    if (!queued) {
      throw new Error('Missing test input');
    }
    const guard = humanDispatchGuard({
      sessionId: 's',
      messages: [queued.message],
      settings,
      isCurrent: () => true,
    });
    const prompt = [{ type: 'text' as const, text: 'input' }];
    const observation = guard.observePrompt?.(prompt, 1).createObservation(
      {
        version: 1,
        lifecycleGeneration: 1,
        runtimeIncarnationId: 'runtime',
        provider: 'CODEX',
        providerSessionId: 'native',
      },
      await runtime.preparePrompt('s', 'runtime', false)
    );
    const provider = vi.fn(async () => {
      expect((await readSubmission(db.prisma, key))?.disposition).toBe('claimed');
      expect(await runtime.preparePrompt('s', 'runtime', false)).toThrow(/review/);
      return { stopReason: 'end_turn' as const };
    });
    const controller = new AcpPromptController({
      isCurrentHandle: () => true,
      stopClient: vi.fn(),
    });
    const handle = createTestProcessHandle({
      providerSessionId: 'sess_native',
      connection: { prompt: provider },
    });
    await controller.sendPrompt('s', handle, prompt, undefined, observation);
    expect(provider).toHaveBeenCalledOnce();
    expect((await readSubmission(db.prisma, key))?.disposition).toBe('settled');
    expect(await runtime.preparePrompt('s', 'runtime', false)).not.toThrow();
  });

  it('does not signal a reused PID or start over an unverified owner', async () => {
    const signals: number[] = [];
    let starts = 0;
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: predecessorId,
          runtimeIncarnationId: 'old',
          runtimeGroupId: child.pid,
          runtimeStartedAt: 'earlier-process',
        },
      });
      const result = await ensureExclusiveRuntime('s', owner, {
        signal: (target, signal) => {
          if (signal !== 0) {
            signals.push(target);
          }
          return process.kill(target, 0);
        },
      });
      if (result === 'available') {
        starts++;
      }
      expect(signals).toEqual([]);
      expect(starts).toBe(0);
      expect(result).toBe('unverified');
      await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).runtimeBlockReason
      ).toMatch(/verify/);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('blocks a legacy provider PID before stale-session recovery or replacement', async () => {
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { status: 'RUNNING', providerProcessPid: process.pid },
    });
    await prepareRuntimeOwnership(owner);
    await agentSessionAccessor.recoverStaleRunning();
    expect(await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).toMatchObject({
      status: 'FAILED',
      providerProcessPid: process.pid,
      runtimeBlockReason: expect.stringMatching(/verify/),
    });
    await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
  });

  it('preserves legacy PID evidence if status recovery runs before ownership setup', async () => {
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { status: 'RUNNING', providerProcessPid: process.pid },
    });
    await agentSessionAccessor.recoverStaleRunning();
    await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
    expect(await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).toMatchObject({
      providerProcessPid: process.pid,
      runtimeBlockReason: expect.stringMatching(/verify/),
    });
  });

  it('never signals a live predecessor even with a matching Darwin start time', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    const signals: Array<NodeJS.Signals | 0> = [];
    try {
      const pid = child.pid!;
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: predecessorId,
          runtimeIncarnationId: 'old',
          runtimeGroupId: pid,
          runtimeStartedAt: readGroupIdentity(pid),
        },
      });
      const result = await ensureExclusiveRuntime('s', owner, {
        platform: 'darwin',
        startup: true,
        deadline: Date.now() + 30,
        signal: (target, signal) => {
          signals.push(signal);
          if (signal !== 0) {
            throw new Error('a reused process group cannot be signalled');
          }
          return process.kill(target, 0);
        },
      });
      expect(result).toBe('unverified');
      expect(new Set(signals)).toEqual(new Set([0]));
      expect(process.kill(-pid, 0)).toBe(true);
      await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('waits for a predecessor to exit on stdin EOF and clears its record only after disappearance', async () => {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const signals: Array<NodeJS.Signals | 0> = [];
    try {
      const pid = child.pid!;
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: predecessorId,
          runtimeIncarnationId: 'old',
          runtimeGroupId: pid,
          runtimeStartedAt: readGroupIdentity(pid),
        },
      });
      const result = await ensureExclusiveRuntime('s', owner, {
        startup: true,
        signal: (target, signal) => {
          signals.push(signal);
          if (signal !== 0) {
            throw new Error('expected passive recovery');
          }
          if (signals.length === 1) {
            child.stdin.end();
            throw Object.assign(new Error('reaping'), { code: 'EPERM' });
          }
          return process.kill(target, 0);
        },
      });
      expect(result).toBe('available');
      expect(new Set(signals)).toEqual(new Set([0]));
      expect(() => process.kill(-pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).runtimeOwnerId
      ).toBeNull();
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('reserves once, rejects a still-live group and ignores stale release', async () => {
    const claim = await reserveRuntime('s', owner, 'a');
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await claim.register(child);
      expect(await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } })).toMatchObject({
        runtimeGroupId: child.pid,
        providerProcessPid: null,
      });
      expect(await ensureExclusiveRuntime('s', owner)).toBe('busy');
      await expect(reserveRuntime('s', owner, 'b')).rejects.toThrow();
      child.kill('SIGKILL');
      await once(child, 'exit');
      await vi.waitFor(async () =>
        expect(await ensureExclusiveRuntime('s', owner)).toBe('available')
      );
      await reserveRuntime('s', owner, 'b');
      await claim.release();
      expect(
        (await db.prisma.agentSession.findUniqueOrThrow({ where: { id: 's' } }))
          .runtimeIncarnationId
      ).toBe('b');
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('leaves a group with a matching start time but unknown lineage alone', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      const pid = child.pid!;
      await db.prisma.agentSession.update({
        where: { id: 's' },
        data: {
          runtimeOwnerId: 'unrelated-owner',
          runtimeIncarnationId: 'old',
          runtimeGroupId: pid,
          runtimeStartedAt: readGroupIdentity(pid),
        },
      });
      expect(await ensureExclusiveRuntime('s', owner)).toBe('unverified');
      expect(process.kill(-pid, 0)).toBe(true);
      await expect(reserveRuntime('s', owner, 'next')).rejects.toThrow(/verify/);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('blocks incomplete registration and unsupported platform evidence', async () => {
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { runtimeOwnerId: predecessorId, runtimeIncarnationId: 'old' },
    });
    expect(await ensureExclusiveRuntime('s', owner)).toBe('unverified');
    await db.prisma.agentSession.update({
      where: { id: 's' },
      data: { runtimeGroupId: 1234, runtimeStartedAt: 'time' },
    });
    expect(await ensureExclusiveRuntime('s', owner, { platform: 'win32' })).toBe('unverified');
  });
});
