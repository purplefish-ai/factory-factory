/**
 * Every recurring job the default application graph registers is started by
 * server startup and stopped by its own entry in the shutdown plan.
 *
 * The real graph is composed with a recording job runner, so registrations
 * come from the code that owns each job rather than from a list kept here.
 * Startup work that is not a job owner and touches the database, processes or
 * the network is stubbed below; job owners stay real.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createIntegrationDatabase,
  destroyIntegrationDatabase,
  type IntegrationDatabase,
} from '@/backend/testing/integration-db';
import { unsafeCoerce } from '@/test-utils/unsafe-coerce';
import type { ApplicationDependencies } from './app-context';
import type { ShutdownPlan } from './application-shutdown';
import type { JobDefinition, JobRunner } from './services/job-runner.service';

type Recording = {
  registered: Set<string>;
  started: Set<string>;
  /** Job name to the plan entries whose stop stopped it. */
  stoppedBy: Map<string, Set<string>>;
  plan: ShutdownPlan | null;
};

const recording = vi.hoisted(() => ({
  current: null as Recording | null,
  /** The recording runner of the module graph loaded last. */
  runner: null as Pick<JobRunner, 'register'> | null,
  /** Test-local plan edits, applied to the plan the server builds. */
  editPlan: (plan: ShutdownPlan): ShutdownPlan => plan,
}));
const stopping = vi.hoisted(() => ({
  entry: null as { getStore(): string | undefined } | null,
}));

vi.mock('@/backend/services/job-runner.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./services/job-runner.service')>();
  /** Records the lifecycle calls and never runs a job. */
  class RecordingJobRunner extends actual.JobRunner {
    override register(definition: JobDefinition): void {
      recording.current?.registered.add(definition.name);
      super.register(definition);
    }
    override start(name: string): void {
      recording.current?.started.add(name);
    }
    override wake(): void {
      // Nothing runs, so there is nothing to wake.
    }
    override stop(name: string): Promise<void> {
      const entry = stopping.entry?.getStore();
      const current = recording.current;
      if (entry && current) {
        const entries = current.stoppedBy.get(name) ?? new Set<string>();
        entries.add(entry);
        current.stoppedBy.set(name, entries);
      }
      return Promise.resolve();
    }
    // The `job-runner` backstop: deliberately stops nothing by name, so a job
    // it alone would stop shows up as unowned.
    override stopAll(): Promise<void> {
      return Promise.resolve();
    }
  }
  const jobRunner = new RecordingJobRunner();
  recording.runner = jobRunner;
  return { ...actual, jobRunner };
});

vi.mock('@/backend/application-shutdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./application-shutdown')>();
  const { AsyncLocalStorage: Storage } =
    await vi.importActual<typeof import('node:async_hooks')>('node:async_hooks');
  const entry = new Storage<string>();
  stopping.entry = entry;
  return {
    ...actual,
    createShutdownPlan: (...args: Parameters<typeof actual.createShutdownPlan>) => {
      const plan = recording.editPlan(actual.createShutdownPlan(...args));
      if (recording.current) {
        recording.current.plan = plan;
      }
      const attributed = <T extends { name: string; stop: () => unknown }>(item: T): T => ({
        ...item,
        stop: () => entry.run(item.name, item.stop),
      });
      return { jobs: plan.jobs.map(attributed), steps: plan.steps.map(attributed) };
    },
  };
});

vi.mock('@/backend/routers/websocket', async () => ({
  createWebSocketServers: (
    await vi.importActual<typeof import('./routers/websocket/websocket-servers')>(
      './routers/websocket/websocket-servers'
    )
  ).createWebSocketServers,
  createChatUpgradeHandler: vi.fn(() => vi.fn()),
  createTerminalUpgradeHandler: vi.fn(() => vi.fn()),
  createSetupTerminalUpgradeHandler: vi.fn(() => vi.fn()),
  createDevLogsUpgradeHandler: vi.fn(() => vi.fn()),
  createPostRunLogsUpgradeHandler: vi.fn(() => vi.fn()),
  createSnapshotsUpgradeHandler: vi.fn(() => vi.fn()),
  createVoiceUpgradeHandler: vi.fn(() => vi.fn()),
  disposeChatTransportForApplication: vi.fn(),
  disposeSnapshotsHandlerState: vi.fn(),
}));

vi.mock('@/backend/trpc/index', () => ({
  appRouter: {},
  createContext: vi.fn(() => () => ({})),
}));

vi.mock('@trpc/server/adapters/express', () => ({
  createExpressMiddleware: vi.fn(() => (_req: unknown, _res: unknown, next: () => void) => next()),
}));

/**
 * Shutdown plan `jobs` entries that drain work which is not a registered job.
 * Add one here only with the reason it is not a `jobRunner` job.
 */
const NON_JOB_DRAINS: Record<string, string> = {
  'claude-model-catalog': 'drains in-flight Claude model discovery probes; nothing recurs',
  'codex-model-catalog': 'drains in-flight Codex model discovery probes; nothing recurs',
  'session-launch-options': 'drains in-flight launch-option discovery; nothing recurs',
};

const BACKSTOP_STEP = 'job-runner';
const PLAN_FILE = 'src/backend/application-shutdown.ts';

/** Every way the recording breaks the rule, each naming the job and the fix. */
function findJobLifecycleGaps({ registered, started, stoppedBy, plan }: Recording): string[] {
  if (!plan) {
    return ['The server built no shutdown plan; server.stop() did not reach createShutdownPlan.'];
  }
  const gaps: string[] = [];
  const planJobs = new Set(plan.jobs.map((job) => job.name));
  const planSteps = new Set(plan.steps.map((step) => step.name));
  for (const name of [...registered].sort()) {
    if (!started.has(name)) {
      gaps.push(
        `Job "${name}" is registered but server startup never starts it: call its owner's ` +
          'start() from startBackgroundWork in src/backend/server.ts, or from the start() of ' +
          'an owner the server already starts.'
      );
    }
    const owners = [...(stoppedBy.get(name) ?? [])].filter((entry) => entry !== BACKSTOP_STEP);
    if (owners.length === 0) {
      gaps.push(
        `Job "${name}" has no entry in the shutdown plan; only the job-runner backstop stops ` +
          `it. Add { name: '${name}', stop: () => services.<owner>.stop() } to jobs in ` +
          `createShutdownPlan (${PLAN_FILE}), with its owner in ShutdownGraph.services, and ` +
          `name '${name}' in the after of each step that tears down what it uses.`
      );
    }
  }
  for (const name of planJobs) {
    if (registered.has(name)) {
      if (!stoppedBy.get(name)?.has(name)) {
        gaps.push(
          `Shutdown job entry "${name}" does not stop the registered job "${name}": make its ` +
            `stop() call the stop() of the job's owner in ${PLAN_FILE}.`
        );
      }
    } else if (!Object.hasOwn(NON_JOB_DRAINS, name)) {
      gaps.push(
        `Shutdown job entry "${name}" matches no registered job: rename it to the job it ` +
          `drains, remove it from ${PLAN_FILE}, or, if it drains work that is not a jobRunner ` +
          'job, add it to NON_JOB_DRAINS in src/backend/server.background-jobs.test.ts with ' +
          'the reason.'
      );
    }
  }
  for (const name of Object.keys(NON_JOB_DRAINS)) {
    if (!planJobs.has(name)) {
      gaps.push(
        `NON_JOB_DRAINS names "${name}", which is no longer a shutdown job entry: remove it ` +
          'from src/backend/server.background-jobs.test.ts.'
      );
    }
  }
  if (!planSteps.has(BACKSTOP_STEP)) {
    gaps.push(`The shutdown plan has no "${BACKSTOP_STEP}" backstop step.`);
  }
  return gaps;
}

let db: IntegrationDatabase;

beforeAll(async () => {
  db = await createIntegrationDatabase();
  vi.stubEnv('BASE_DIR', join(db.tempDir, 'application'));
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await destroyIntegrationDatabase(db);
});

/** Compose the default graph, start a server on it and stop it, recording the job lifecycle. */
async function recordServerLifecycle(
  editGraph: (runner: Pick<JobRunner, 'register'>) => void = () => undefined
): Promise<Recording> {
  const current: Recording = {
    registered: new Set(),
    started: new Set(),
    stoppedBy: new Map(),
    plan: null,
  };
  recording.current = current;
  try {
    // Singletons register when their module loads, so each recording loads a
    // fresh module graph.
    vi.resetModules();
    const runScript =
      await vi.importActual<typeof import('./services/run-script')>('./services/run-script');
    vi.spyOn(runScript.RunScriptService.prototype, 'registerShutdownHandlers').mockImplementation(
      () => undefined
    );
    const { createApplication, createDefaultApplicationDependencies } =
      await vi.importActual<typeof import('./app-context')>('./app-context');
    const { createServer } = await vi.importActual<typeof import('./server')>('./server');
    const runner = recording.runner;
    if (!runner) {
      throw new Error('The application graph did not load the recording job runner');
    }
    const dependencies = createDefaultApplicationDependencies();
    stubStartupWorkThatOwnsNoJob(dependencies);
    editGraph(runner);
    const server = createServer(createApplication(dependencies), 0);
    try {
      await server.start();
    } finally {
      await server.stop();
    }
    return current;
  } finally {
    recording.current = null;
  }
}

/**
 * Startup calls on members that own no job but would start provider CLIs,
 * change Tailscale Serve or install hooks that outlive the test.
 */
function stubStartupWorkThatOwnsNoJob({ services, lifecycle }: ApplicationDependencies) {
  const resolved = async () => undefined;
  vi.spyOn(services.configService, 'shouldEmitBackendPort').mockReturnValue(false);
  vi.spyOn(services.portShareService, 'stopStaleShares').mockImplementation(resolved);
  vi.spyOn(services.portShareService, 'cleanup').mockImplementation(resolved);
  vi.spyOn(services.sessionConfigService, 'warmLaunchOptions').mockImplementation(resolved);
  vi.spyOn(services.claudeModelCatalogService, 'getModels').mockResolvedValue([]);
  vi.spyOn(services.codexModelCatalogService, 'getModels').mockResolvedValue(
    unsafeCoerce({ models: [] })
  );
  vi.spyOn(lifecycle.eventCollector, 'start').mockImplementation(() => undefined);
  lifecycle.interceptors = {
    register: vi.fn(),
    start: vi.fn(resolved),
    stop: vi.fn(resolved),
  };
}

describe('background jobs in the default application graph', () => {
  it('starts every registered job and stops each from its own shutdown entry', async () => {
    const recorded = await recordServerLifecycle();

    expect(recorded.registered.size).toBeGreaterThan(0);
    expect(findJobLifecycleGaps(recorded)).toEqual([]);
  }, 60_000);

  it('names the job and the fix when the shutdown plan leaves a job out', async () => {
    recording.editPlan = (plan) => ({
      ...plan,
      jobs: plan.jobs.filter((job) => job.name !== 'periodic-task-poll'),
    });
    try {
      const recorded = await recordServerLifecycle();

      expect(findJobLifecycleGaps(recorded)).toEqual([
        expect.stringMatching(
          /^Job "periodic-task-poll" has no entry in the shutdown plan; .*Add \{ name: 'periodic-task-poll', stop: \(\) => services\.<owner>\.stop\(\) \} to jobs in createShutdownPlan/
        ),
      ]);
    } finally {
      recording.editPlan = (plan) => plan;
    }
  }, 60_000);

  it('names the job and the fix when startup never starts a registered job', async () => {
    const recorded = await recordServerLifecycle((runner) => {
      runner.register({
        name: 'never-started',
        intervalMs: 1000,
        run: async () => undefined,
      });
    });

    expect(findJobLifecycleGaps(recorded)).toEqual([
      expect.stringMatching(
        /^Job "never-started" is registered but server startup never starts it: call its owner's start\(\) from startBackgroundWork/
      ),
      expect.stringMatching(/^Job "never-started" has no entry in the shutdown plan;/),
    ]);
  }, 60_000);
});
