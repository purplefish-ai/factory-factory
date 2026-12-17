import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import { JobRunner } from '@/backend/services/job-runner.service';
import { SessionDomainService } from '@/backend/services/session';
import type { UpdateSupervisorMessage } from '@/shared/application-updates';
import { ApplicationUpdateService } from './application-update.service';

const owned: ApplicationUpdateService[] = [];
afterEach(async () => {
  await Promise.all(owned.splice(0).map((service) => service.stop()));
  applicationUpdateAdmission.release();
});
function setup(manualCommand?: string, withSupervisor = true) {
  const ipc = new EventEmitter();
  const sent: unknown[] = [];
  const updateReady = vi.fn();
  const send = vi.fn((message: UpdateSupervisorMessage) => {
    sent.push(message);
    if (message.type === 'update-ready') {
      updateReady();
    }
  });
  const release = {
    check: vi.fn(async () => ({
      currentVersion: '1.0.0',
      notices: [
        {
          id: 'factory-factory' as const,
          label: 'Factory Factory',
          currentVersion: '1.0.0',
          latestVersion: '1.1.0',
        },
      ],
    })),
  };
  const gate = applicationUpdateAdmission;
  const domain = new SessionDomainService();
  const canSwitchWriter = vi.fn(() => gate.canSwitchWriter(() => domain.hasPendingUpdateWork()));
  const jobs = new JobRunner();
  let busy = false;
  const service = new ApplicationUpdateService({
    release,
    manualCommand,
    admission: gate,
    hasWork: () => busy,
    canSwitchWriter,
    jobs,
    supervisor: withSupervisor
      ? {
          send,
          subscribe: (listener) => {
            ipc.on('message', listener);
            return () => ipc.off('message', listener);
          },
        }
      : undefined,
  });
  owned.push(service);
  service.start();
  const emit = (message: unknown) => ipc.emit('message', message);
  const supported = () =>
    emit({
      type: 'update-capabilities',
      automaticUpdate: true,
      manualCommand: 'npm install -g factory-factory@latest',
    });
  return {
    service,
    updateReady,
    domain,
    canSwitchWriter,
    release,
    gate,
    jobs,
    sent,
    send,
    emit,
    supported,
    setBusy: (value: boolean) => {
      busy = value;
    },
  };
}

async function waitingUpdate() {
  const fixture = setup();
  fixture.supported();
  await fixture.service.requestUpdate('1.1.0');
  fixture.emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  return fixture;
}

const message = {
  id: 'queued-before-update',
  text: 'Run the tests',
  timestamp: '2026-12-17T00:00:00.000Z',
  settings: {
    selectedModel: null,
    reasoningEffort: null,
    thinkingEnabled: false,
    planModeEnabled: false,
  },
};

it('refuses to replace a backend with queued work and no running process', async () => {
  const { service, updateReady, domain, gate, sent, emit } = await waitingUpdate();
  const { id } = message;
  expect(domain.enqueue('s', message)).toEqual({ position: 0 });
  await service.pollIdle();
  const queueIds = domain.getQueueSnapshot('s').map((entry) => entry.id);
  expect(updateReady).not.toHaveBeenCalled();
  expect(queueIds).toEqual([id]);
  expect(sent.at(-1)).toEqual({ type: 'update-cancel' });
  expect(gate.isClosed()).toBe(true);
  emit({ type: 'update-status', status: { phase: 'idle' } });
  expect((await service.checkUpdates()).status).toMatchObject({
    phase: 'failed',
    error: expect.stringMatching(/queued/i),
  });
  expect(domain.enqueue('s', { ...message, id: 'after-refusal' })).toEqual({ position: 1 });
  domain.clearQueuedWork('s');
  await service.requestUpdate('1.1.0');
  emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  await service.pollIdle();
  expect(updateReady).toHaveBeenCalledOnce();
});

it('includes messages removed from the queue for dispatch in the drain', async () => {
  const { service, updateReady, domain } = await waitingUpdate();
  const release = domain.trackDispatchBatch('s', [message]);
  try {
    await service.pollIdle();
    expect(updateReady).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it('rechecks work accepted by the last concurrent admission', async () => {
  const { service, gate, domain, updateReady } = await waitingUpdate();
  const admission = Promise.withResolvers<void>();
  const pending = gate.run(async () => {
    await admission.promise;
    domain.projectHumanQueue('s', 1, [message]);
  });
  await service.pollIdle();
  expect(gate.isClosed()).toBe(false);
  admission.resolve();
  await pending;
  await service.pollIdle();
  expect(updateReady).not.toHaveBeenCalled();
  expect(domain.getQueueSnapshot('s')).toEqual([message]);
});

it('discards a stale successful check when the supervisor cancels and another update starts', async () => {
  const { service, gate, canSwitchWriter, emit, updateReady, domain } = await waitingUpdate();
  const check = Promise.withResolvers<boolean>();
  canSwitchWriter.mockReturnValueOnce(check.promise);
  const pending = service.pollIdle();
  expect(gate.isClosed()).toBe(true);
  expect(domain.enqueue('s', message)).toMatchObject({ error: expect.stringContaining('update') });
  await service.pollIdle();
  await service.cancelUpdate();
  emit({ type: 'update-status', status: { phase: 'idle' } });
  await service.requestUpdate('1.1.0');
  emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  domain.enqueue('s', message);
  await service.pollIdle();
  check.resolve(true);
  await pending;
  expect(updateReady).not.toHaveBeenCalled();
});

it('fails closed when the writer check throws and keeps its details private', async () => {
  const { service, canSwitchWriter, updateReady, emit, gate } = await waitingUpdate();
  canSwitchWriter.mockRejectedValueOnce(new Error('sensitive details'));
  await service.pollIdle();
  expect(updateReady).not.toHaveBeenCalled();
  expect(gate.isClosed()).toBe(true);
  emit({ type: 'update-status', status: { phase: 'idle' } });
  const { status } = await service.checkUpdates();
  expect(status.phase).toBe('failed');
  expect(status.error).not.toContain('sensitive details');
});

describe('application update orchestration', () => {
  it('offers manual guidance without a supervisor and rejects installation', async () => {
    const { service } = setup(undefined, false);
    expect(await service.checkUpdates()).toMatchObject({
      automaticUpdate: false,
      status: { phase: 'idle' },
      manualCommand: 'npm install -g factory-factory@latest',
    });
    await expect(service.requestUpdate('1.1.0')).rejects.toThrow('automatic');
  });
  it('preserves installation-specific guidance without an updater parent', async () => {
    const { service } = setup('Download the latest Factory Factory desktop release.', false);
    expect(await service.checkUpdates()).toMatchObject({
      automaticUpdate: false,
      manualCommand: 'Download the latest Factory Factory desktop release.',
    });
  });
  it('accepts only the advertised stable app release and coalesces concurrent requests', async () => {
    const { service, supported, sent } = setup();
    supported();
    await expect(service.requestUpdate('1.1.0; malicious')).rejects.toThrow(
      'Invalid release version'
    );
    await expect(service.requestUpdate('2.0.0')).rejects.toThrow('advertised');
    const statuses = await Promise.all([
      service.requestUpdate('1.1.0'),
      service.requestUpdate('1.1.0'),
    ]);
    expect(statuses).toEqual([
      { phase: 'waiting', targetVersion: '1.1.0' },
      { phase: 'waiting', targetVersion: '1.1.0' },
    ]);
    expect(sent.filter((value) => JSON.stringify(value).includes('update-request'))).toEqual([
      { type: 'update-request', version: '1.1.0' },
    ]);
  });
  it('rejects offline checks without sending an installation request', async () => {
    const { service, supported, release, sent } = setup();
    supported();
    release.check.mockRejectedValueOnce(new Error('Offline'));
    await expect(service.requestUpdate('1.1.0')).rejects.toThrow('Offline');
    expect(sent).toEqual([{ type: 'update-hello' }]);
  });
  it('waits for parent acknowledgement and all work before atomically fencing admission', async () => {
    const { service, supported, sent, emit, gate, setBusy } = setup();
    supported();
    await service.requestUpdate('1.1.0');
    await service.pollIdle();
    expect(gate.isClosed()).toBe(false);
    emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
    setBusy(true);
    await service.pollIdle();
    expect(gate.isClosed()).toBe(false);
    setBusy(false);
    let complete!: () => void;
    const work = gate.run(
      () =>
        new Promise<void>((resolve) => {
          complete = resolve;
        })
    );
    await service.pollIdle();
    expect(gate.isClosed()).toBe(false);
    complete();
    await work;
    await service.pollIdle();
    expect(gate.isClosed()).toBe(true);
    await expect(gate.run(async () => undefined)).rejects.toThrow('update');
    expect(sent.at(-1)).toEqual({ type: 'update-ready' });
    await service.pollIdle();
    expect(sent.filter((value) => JSON.stringify(value).includes('update-ready'))).toHaveLength(1);
    emit({ type: 'update-status', status: { phase: 'failed', error: 'disk full' } });
    expect(gate.isClosed()).toBe(false);
    await expect(gate.run(async () => 42)).resolves.toBe(42);
  });
  it('cancels waiting work and ignores malformed IPC', async () => {
    const { service, supported, sent, emit, gate } = setup();
    supported();
    emit({ type: 'update-status', status: { phase: 'malformed' } });
    await service.requestUpdate('1.1.0');
    emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
    await service.pollIdle();
    expect(gate.isClosed()).toBe(true);
    expect(await service.cancelUpdate()).toEqual({ phase: 'waiting', targetVersion: '1.1.0' });
    expect(gate.isClosed()).toBe(true);
    emit({ type: 'update-status', status: { phase: 'idle' } });
    expect(gate.isClosed()).toBe(false);
    expect(sent.at(-1)).toEqual({ type: 'update-cancel' });
    emit({ type: 'update-status', status: { phase: 'preparing', targetVersion: '1.1.0' } });
    await expect(service.cancelUpdate()).rejects.toThrow('preparing');
  });
});

it('keeps readiness fenced during backend shutdown and stops polling', async () => {
  const { service, supported, emit, gate, jobs } = setup();
  supported();
  await service.requestUpdate('1.1.0');
  emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  await service.pollIdle();
  await service.stop();
  expect(gate.isClosed()).toBe(true);
  expect(jobs.isRunning('application-update-idle')).toBe(false);
});

it('keeps admission closed while the supervisor waits, prepares and restarts', async () => {
  const { service, supported, emit, gate } = setup();
  supported();
  await service.requestUpdate('1.1.0');
  emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  await service.pollIdle();
  expect(gate.isClosed()).toBe(true);
  for (const phase of ['waiting', 'preparing', 'restarting'] as const) {
    emit({ type: 'update-status', status: { phase, targetVersion: '1.1.0' } });
    expect(gate.isClosed()).toBe(true);
  }
});

it('retries a previously validated failed target when release metadata is unavailable after restart', async () => {
  const { service, supported, emit, release, sent } = setup();
  supported();
  emit({
    type: 'update-status',
    status: { phase: 'failed', targetVersion: '1.1.0', error: 'Registry unavailable' },
  });
  release.check.mockResolvedValue({ currentVersion: '1.0.0', notices: [] });
  await expect(service.requestUpdate('1.2.0')).rejects.toThrow('advertised');
  await expect(service.requestUpdate('1.1.0')).resolves.toMatchObject({
    phase: 'waiting',
    targetVersion: '1.1.0',
  });
  expect(sent).toContainEqual({ type: 'update-request', version: '1.1.0' });
});

it('releases admission and returns a failed status when cancellation cannot reach the supervisor', async () => {
  const { service, supported, emit, gate, send } = setup();
  supported();
  await service.requestUpdate('1.1.0');
  emit({ type: 'update-status', status: { phase: 'waiting', targetVersion: '1.1.0' } });
  await service.pollIdle();
  expect(gate.isClosed()).toBe(true);
  send.mockImplementationOnce(() => {
    throw new Error('Update supervisor disconnected.');
  });
  await expect(service.cancelUpdate()).resolves.toEqual({
    phase: 'failed',
    targetVersion: '1.1.0',
    error: 'Update supervisor disconnected.',
  });
  expect(gate.isClosed()).toBe(false);
});

it.each(['waiting', 'preparing', 'restarting'])(
  'ignores a %s status without a target at the IPC boundary',
  async (phase) => {
    const { service, emit } = setup();
    emit({ type: 'update-status', status: { phase } });
    expect((await service.checkUpdates()).status).toEqual({ phase: 'idle' });
  }
);
