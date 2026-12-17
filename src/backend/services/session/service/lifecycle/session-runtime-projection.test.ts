import { expect, it } from 'vitest';
import { SessionDomainService } from '@/backend/services/session/service/store/session-domain.service';
import type { SessionRuntimeState } from '@/shared/session-runtime';
import { createLifecycleHarness } from './session-lifecycle.test-helpers';

function setup() {
  const h = createLifecycleHarness();
  const domain = new SessionDomainService();
  h.sessionDomainService.getRuntimeSnapshot.mockImplementation((id) =>
    domain.getRuntimeSnapshot(id)
  );
  h.sessionDomainService.setRuntimeSnapshot.mockImplementation((id, runtime) =>
    domain.setRuntimeSnapshot(id, runtime)
  );
  const read = () => h.service.getRuntimeSnapshot(h.session.id);
  const load = () => domain.prepareLoad(h.session.id, read()).sessionRuntime;
  const updates: SessionRuntimeState[] = [];
  domain.on('runtime_changed', ({ runtime }) => updates.push(runtime));
  return { ...h, domain, id: h.session.id, read, load, updates };
}

it('publishes the same failed turn to current viewers, lifecycle reads and replay', () => {
  const { domain, id, runtimeManager, handle, read, load, updates } = setup();
  runtimeManager.getClient.mockReturnValue(handle);
  runtimeManager.isSessionWorking.mockReturnValue(true);
  domain.markRunning(id);
  domain.markError(id, 'Provider failed');

  const failure = updates.at(-1);
  expect(failure).toMatchObject({
    phase: 'error',
    processState: 'alive',
    activity: 'IDLE',
    errorMessage: 'Provider failed',
  });
  expect(read()).toEqual(failure);
  expect(load()).toEqual(failure);
  expect(updates).toHaveLength(2);
  domain.markRunning(id);
  expect(read().phase).toBe('running');
  expect(read().errorMessage).toBeUndefined();
});

it.each([true, false])('reports idle activity during stop with a live handle: %s', (live) => {
  const { domain, id, runtimeManager, handle, read, load } = setup();
  domain.markRunning(id);
  const updatedAt = domain.getRuntimeSnapshot(id).updatedAt;
  runtimeManager.getClient.mockReturnValue(live ? handle : undefined);
  runtimeManager.isSessionWorking.mockReturnValue(live);
  runtimeManager.isStopInProgress.mockReturnValue(true);
  const stopping = { phase: 'stopping', processState: 'alive', activity: 'IDLE', updatedAt };
  expect(read()).toMatchObject(stopping);
  expect(domain.getRuntimeSnapshot(id).phase).toBe('running');
  expect(load()).toMatchObject(stopping);
  expect(domain.runtimeCombinations.counts().flagged).toEqual([]);
});

it('keeps a stop request visible before the runtime manager removes the live handle', () => {
  const { domain, id, runtimeManager, handle, read } = setup();
  runtimeManager.getClient.mockReturnValue(handle);
  runtimeManager.isSessionWorking.mockReturnValue(true);
  domain.setRuntimeSnapshot(id, {
    phase: 'stopping',
    processState: 'alive',
    activity: 'IDLE',
    updatedAt: 'now',
  });
  expect(read()).toMatchObject({ phase: 'stopping', activity: 'IDLE' });
});

it('retains pending provider recovery through reload until background activity ends', () => {
  const { domain, id, runtimeManager, handle, load } = setup();
  runtimeManager.getClient.mockReturnValue(handle);
  domain.setRuntimeSnapshot(id, {
    phase: 'running',
    processState: 'alive',
    activity: 'WORKING',
    errorMessage: 'Token limit',
    updatedAt: 'now',
  });
  runtimeManager.isSessionWorking.mockReturnValue(true);
  expect(load()).toMatchObject({
    phase: 'running',
    activity: 'WORKING',
    errorMessage: 'Token limit',
  });
  runtimeManager.isSessionWorking.mockReturnValue(false);
  expect(load()).toMatchObject({ phase: 'error', activity: 'IDLE', errorMessage: 'Token limit' });
});

it('keeps hook metadata on live reads without changing activity or time', () => {
  const { domain, id, runtimeManager, handle, read } = setup();
  runtimeManager.getClient.mockReturnValue(handle);
  runtimeManager.isSessionWorking.mockReturnValue(false);
  domain.markIdle(id, 'alive');
  const updatedAt = domain.getRuntimeSnapshot(id).updatedAt;
  const activeHook = { eventName: 'SessionStart', startedAtMs: 1_795_000_000_000 };
  domain.setActiveHook(id, activeHook);
  expect(read()).toMatchObject({ phase: 'idle', activity: 'IDLE', activeHook, updatedAt });
});

it('retains provider recovery on reconnect until a new process starts', async () => {
  const { domain, id, runtimeManager, handle, service } = setup();
  domain.setRuntimeSnapshot(id, {
    phase: 'running',
    processState: 'alive',
    activity: 'WORKING',
    errorMessage: 'Token limit',
    updatedAt: 'now',
  });
  runtimeManager.getClient.mockReturnValue(handle);
  runtimeManager.isSessionWorking.mockReturnValue(true);
  await service.getOrCreateSessionClient(id);
  expect(domain.getRuntimeSnapshot(id)).toMatchObject({
    phase: 'running',
    activity: 'WORKING',
    errorMessage: 'Token limit',
  });
  runtimeManager.isSessionWorking.mockReturnValue(false);
  await service.getOrCreateSessionClient(id);
  expect(domain.getRuntimeSnapshot(id)).toMatchObject({
    phase: 'error',
    activity: 'IDLE',
    errorMessage: 'Token limit',
  });
  runtimeManager.getClient.mockReturnValue(undefined);
  await service.getOrCreateSessionClient(id);
  expect(domain.getRuntimeSnapshot(id).phase).toBe('idle');
  expect(domain.getRuntimeSnapshot(id).errorMessage).toBeUndefined();
});

it('settles startup when the installed client is ready without work', async () => {
  const { domain, id, runtimeManager, handle, service } = setup();
  domain.setRuntimeSnapshot(id, {
    phase: 'starting',
    processState: 'alive',
    activity: 'IDLE',
    updatedAt: 'now',
  });
  runtimeManager.getClient.mockReturnValue(handle);
  runtimeManager.isSessionWorking.mockReturnValue(false);
  await service.getOrCreateSessionClient(id);
  expect(domain.getRuntimeSnapshot(id)).toMatchObject({
    phase: 'idle',
    processState: 'alive',
    activity: 'IDLE',
  });
});
