# Design Doc: Bounded Workspace Initialization Queue

> **Status:** Implemented, with the decisions in [Decisions](#decisions) and the
> departures listed in [As built](#as-built). Line references in the problem
> statement are from `5d5ebd42`, before the change.

## Summary

When a parent workspace spawns many child workspaces at once, every child starts
initializing at the same moment. Nothing limits how many initializations run
together across workspaces: each one fetches from the same repository, adds a
worktree to it, runs the project's setup scripts (typically a full dependency
install) and starts an agent process. Running that work N times at once contends
on Git locks, CPU, memory, disk and the network. Initializations then fail or
exceed their deadlines.

This proposal adds one process-wide **initialization slot pool** with a default
size of **1**: workspaces set up one at a time. An initialization waits for a
slot before it moves its workspace from NEW to PROVISIONING, and gives the slot
back once the default agent session has started, before the first turn is
dispatched. Workspaces waiting for a slot stay NEW. NEW is already a durable,
recoverable state, so a restart loses nothing that is waiting in the in-memory
queue.

## Problem statement

### What happens today

A parent agent calls the `spawn_child_workspace` MCP tool
(`src/backend/mcp/workspace-mcp-server.ts:63`) once per child. Each call goes
through `createChildWorkspace` (`workspace-children.orchestrator.ts`) to
`launchChildWorkspace` (`workspace-launch.orchestrator.ts:87`). That function
persists the workspace, creates its default session and then **fires
initialization without awaiting it**:

```ts
void ports.initializeWorktree(workspace.id).catch(...)   // workspace-launch.orchestrator.ts:109
```

The interactive and periodic-task launches do the same (`:126`, `:281`). The
tool returns immediately, so a parent that spawns ten children starts ten
initializations within a second or two.

`initializeWorkspaceWorktree` sends the work through
`enqueueWorkspaceInitializationTask`. That queue
(`workspace-init.orchestrator.ts:915`, keyed by `workspaceInitializationTails`
at `:67`) serializes initializations **of one workspace** so that a retry never
overlaps the first attempt. It never makes one workspace wait for another, so
the number of initializations running at once has no upper limit.

### What each initialization does

`runWorkspaceInitialization` (`workspace-init.orchestrator.ts:749`) runs these
steps:

| Step                  | Code                                                                         | Shared resource it contends on                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| NEW → PROVISIONING    | `startProvisioningOrLog` (`:758`)                                            | SQLite (cheap)                                                                                                                 |
| Base branch check     | `gitOpsService.ensureBaseBranchExists`                                       | The project's main repository                                                                                                  |
| Fetch                 | `git fetch origin <base>` in the main repo (`git.client.ts:168`, `:253`)     | `refs/remotes/origin/<base>.lock`, `FETCH_HEAD`, the network. Every child of one project fetches the same ref at the same time |
| Worktree add          | `git worktree add -b <branch> <path> origin/<base>` (`git.client.ts:195`)    | `.git/worktrees/`, and `.git/config` when Git records upstream tracking for a branch started from `origin/<base>`              |
| Terminal              | `startDefaultTerminal`                                                       | One PTY per workspace                                                                                                          |
| Setup scripts         | `executeStartupScriptPipeline` (`:849`)                                      | CPU, memory, disk and package-manager caches. For this repository that is a full `pnpm install` per worktree                   |
| READY                 | `workspaceStateMachine.markReady`                                            | SQLite                                                                                                                         |
| Default agent session | `startDefaultAgentSession` → `sessionLifecycleService.startSession` (`:404`) | One provider CLI process each, under a 30 s ACP handshake deadline and a 120 s session creation deadline                       |
| First turn            | `tryDispatchNextMessage` (`:417`)                                            | The provider's API, at the provider's rate limits                                                                              |

### How this fails when N initializations run together

- **Git lock collisions.** Concurrent `git fetch` of the same ref in one
  repository races on the ref lock. A failed fetch is tolerated: the code falls
  back to local or stale refs, so the child silently branches from an older
  base. Concurrent `git worktree add` calls that write `.git/config` can fail
  with `could not lock config file`. That failure is fatal for the
  initialization, and the workspace goes to FAILED.
- **Resource exhaustion during setup.** N parallel dependency installs saturate
  CPU and disk. Setup scripts then exceed their configured
  `startupScriptTimeout`, or take so long that the machine becomes unusable.
- **Agent startup deadlines.** Once setup finishes, N provider processes start
  together on a machine that is already loaded. The
  [ACP session creation deadline record](../decisions/2026-11-13-acp-session-creation-has-its-own-deadline.md)
  already notes that session creation "can block for tens of seconds on a loaded
  machine". When it passes 120 s, the workspace is READY but has no running
  agent.

The reported failure is the first one: Git could not handle so many worktrees
being created at once. The local `server.log` holds no copy of the error text
(its `Failed to initialize workspace worktree` entries come from
integration-test fixtures that write to the same log), so the reproduction in
[Verification](#verification) should capture it. The other two failure modes
follow from the same burst and are bounded by the same slot.

### Requirements

1. At most `K` ordinary workspace initializations do provisioning work at once,
   with `K = 1` by default.
2. Excess initializations wait in FIFO order. A launch that queues still returns
   immediately, so `spawn_child_workspace` and the create-workspace procedure
   keep their current latency.
3. A waiting workspace keeps a truthful, recoverable status, and a restart while
   workspaces are waiting loses none of them.
4. No deadlocks. In particular, a parent that spawns children while its own
   initialization still holds a slot must not block forever.
5. Existing invariants hold: per-workspace serialization, READY before the agent
   starts, stale PROVISIONING recovery, and application-update admission.

## Proposed design

### 1. A process-wide slot pool

Add `workspace-init-slots.ts` to
`src/backend/orchestration/workspace-lifecycle/`. That directory already "owns
the order of those steps and the in-process queues around them", according to
its guide. The module is a small counting semaphore:

```ts
export interface InitializationSlot { release(): void }   // idempotent

export class InitializationSlotPool {
  constructor(private readonly limit: () => number) {}
  acquire(input: { workspaceId: string; priority: 'interactive' | 'background'; signal?: AbortSignal }): Promise<InitializationSlot>;
  /** For logs, tests and the waiting status (section 10). */
  snapshot(): { active: string[]; waiting: Array<{ workspaceId: string; priority: string }> };
  onChange(listener: (snapshot: ReturnType<InitializationSlotPool['snapshot']>) => void): () => void;
}
```

- The limit comes from `configService` (a new `WORKSPACE_INIT_CONCURRENCY`
  entry, default `1`, minimum `1`), never from `process.env`. It is read on each
  acquire, so tests can change it.
- Waiters are served FIFO within each priority, and `interactive` waiters go
  before `background` ones (see [Priority](#3-priority)). `p-limit`, which the
  GitHub capsule already uses for `ghExecLimit`, cannot express priority or let
  a slot be released before its task settles. A custom pool of about 50 lines is
  simpler than adapting it.
- `release()` is idempotent, so the early release (section 2) and the `finally`
  safety-net release can both call it.
- The one pool instance is private to the initialization queue module; callers
  reach it through `workspaceInitQueue` (see [As built](#as-built)).

### 2. Where the slot is held

Inside `runWorkspaceInitialization`, which already runs inside that workspace's
per-workspace tail:

```
per-workspace tail ─► acquire slot ─► NEW→PROVISIONING ─► worktree ─► setup scripts ─► READY
                       ─► startSession (handshake + session creation) ─► release slot
                       ─► tryDispatchNextMessage / retryQueuedDispatchAfterWorkspaceReady
finally: release slot (no-op if already released)
```

**Acquire before `startProvisioningOrLog`.** A waiting workspace then stays
**NEW**, and three things follow:

- The stale PROVISIONING sweep (`findNeedingWorktree` with a 10-minute
  `initStartedAt` threshold) never sees a workspace that is only waiting, so it
  cannot mark one FAILED.
- `initStartedAt`, and the UI's elapsed setup time, measure provisioning, not
  time spent waiting.
- A crash or shutdown leaves waiting workspaces NEW, and startup reconciliation
  (`startNewWorkspaceInitialization`) already initializes NEW workspaces. This
  meets requirement 3 without a persistent queue.

**Release after `startSession` resolves and before the first dispatch.** Agent
process startup is part of the contention, so it holds the slot. The first turn
must not hold it, for two reasons:

- A turn can run for many minutes, so holding the slot through it would leave
  the pool effectively serial.
- **Deadlock (requirement 4).** If the first turn held a slot, a parent whose
  first turn calls `spawn_child_workspace` would keep its slot while its
  children waited for one. With `K = 1`, a single such parent would block its
  own children forever. Releasing before dispatch removes this cycle.

`startDefaultAgentSession` therefore receives the slot and releases it between
`startSession` and `tryDispatchNextMessage`. When there is no prepared session,
or `startSession` throws, the `finally` releases it.

When the slot is acquired, the existing `guard?.check()` / `assertCurrent()`
pair runs again, because the world may have changed during the wait. A workspace
that was archived or deleted while waiting must end as a quiet no-op:
`startProvisioningOrLog` already returns `false` when the transition is not
allowed. A test pins this.

### 3. Priority

FIFO alone puts a human who creates one workspace behind a burst of ten children
and waits several setup durations for the result. Callers pass a priority:

| Caller                                                                    | Priority      |
| ------------------------------------------------------------------------- | ------------- |
| Interactive launch (MANUAL, RESUME_BRANCH, issue sources)                 | `interactive` |
| User-initiated retry (`init.trpc.ts`, both FAILED and READY-with-warning) | `interactive` |
| Child-workspace launch                                                    | `background`  |
| Periodic-task launch                                                      | `background`  |
| Reconciliation (startup and periodic)                                     | `background`  |
| Event automation launch                                                   | `background`  |

Background work can wait indefinitely only while interactive work keeps arriving
continuously. That is acceptable for a local, single-user application. If it
ever becomes a problem, the fix is aging: promote a waiter after a few minutes.

Priority is an option on `initializeWorkspaceWorktree(workspaceId, options)`.
`WorkspaceLaunchPorts.initializeWorktree` already carries options, so the launch
orchestrator sets it per source.

### 4. Which tasks take a slot

`enqueueWorkspaceInitializationTask` has four kinds of caller. Only the ones
that do physical provisioning take a slot:

| Task                                                                 | Takes a slot      | Why                                                                                                           |
| -------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `initializeWorkspaceWorktree` (launch, retry, reconciliation)        | Yes               | Git, setup scripts and agent start                                                                            |
| READY-with-warning setup rerun (`init.trpc.ts:249`)                  | Yes               | Reruns the setup pipeline                                                                                     |
| `recoverStaleProvisioningWorkspace`                                  | No                | A database update and at most one worktree removal. It must not wait behind provisioning work                 |
| Event workspace initializer (`event-workspace-init.orchestrator.ts`) | Yes, `background` | Same Git, setup and worktree work. Its deadline needs care; see [section 11](#11-event-automation-workspaces) |

The slot is acquired inside the task body, not inside
`enqueueAdmittedInitialization`, so the per-workspace tail stays a pure
serialization primitive. For the READY-with-warning rerun, the procedure
acquires the slot inside the task it already passes in.

### 5. Reconciliation must not queue a workspace twice

Every five minutes, `reconcileWorkspaces` (`reconciliation.service.ts:240`)
calls `initializeWorktree` for **every NEW workspace**. Today that window is a
fraction of a second. With a queue, a NEW workspace may legitimately wait for
minutes, so each reconciliation pass would queue a second initialization behind
the first. When that second one ran, it would hit
`Cannot start provisioning from status: READY` and still occupy a place in the
queue.

Add `isWorkspaceInitializationPending(workspaceId)`, which is
`workspaceInitializationTails.has(workspaceId)`, to the reconciliation bridge.
`initializeNewWorkspace` skips pending workspaces.
`recoverStaleProvisioningWorkspace` already uses the same check.

### 6. The FAILED retry path enters PROVISIONING before it queues

`retryInitialization` in `init.trpc.ts:27` calls `startProvisioning`
synchronously, so that a retry-limit error reaches the caller, and then queues
with `provisioningAlreadyStarted: true`. A retried workspace therefore waits in
PROVISIONING, not NEW. This is safe:

- The stale sweep skips it while its tail is pending.
- After a restart, startup recovery marks it FAILED with the existing "Please
  retry" message.

The behavior is acceptable. Interactive priority keeps that wait short, and the
board and setup log show the queue position whatever the status (see
[As built](#as-built)). Moving the retry-count check into the slot is not worth
the churn.

### 7. Observability

- `debug` log on enqueue, with the workspace, priority and queue position.
  `info` log on acquire with `waitMs`, and on release with `heldMs`.
- `warn` when a slot is held longer than 20 minutes. This flags a stuck setup
  script that is starving the queue. Nothing is aborted automatically: setup
  scripts already have their own timeout.

### 8. Application update and shutdown

- `enqueueWorkspaceInitializationTask` runs inside
  `applicationUpdateAdmission.run`, so a waiting initialization counts as active
  work, and an update cannot close admission until the queue drains. That is the
  correct behavior, because starting provisioning mid-update is unsafe. It does
  mean that a burst of ten children delays update readiness by about ten setup
  durations. That cost is acceptable now and should be documented in the
  application update guide when this ships.
- Shutdown has no init drain today, and none is added. Waiting workspaces are
  NEW and resume after restart; in-flight ones are handled by the existing stale
  PROVISIONING recovery.

### 9. Failed initializations

Failure handling itself is unchanged. `handleWorkspaceInitFailure`
(`workspace-init-cleanup.ts`) marks the workspace FAILED with its error, removes
a worktree this attempt created but never registered, and closes the
auto-created terminal. No agent is running, because the agent starts only after
READY. Nothing retries automatically: a person retries, up to three times
(`init.trpc.ts`). A failing setup script still ends READY with a warning.

The queue adds two rules:

- **A failure always frees its slot.** The `finally` release covers every
  in-process exit, so a Git error, a thrown exception or a script timeout lets
  the next waiter start. A process crash loses the in-memory queue, and restart
  recovery takes over as described in section 2.
- **A retry queues again.** It acquires a slot like any other initialization, at
  `interactive` priority.

**A child's failure notifies its parent.** Today a parent hears about a child
only when a PR is opened or merged, or the child is archived. A parent that
spawned ten children has no signal that one of them never started. When
initialization of a `CHILD_WORKSPACE` ends FAILED, the cleanup calls
`fireLifecycleNotification(childId, ...)` with the child's name and error, e.g.
"Child workspace _X_ failed to set up: <error>". The parent's agent can then
report it, retry it, or carry on without it. The notification is best-effort: a
delivery failure is logged and never changes the child's FAILED state. A
workspace that was deleted or archived while initializing sends nothing.

Automatic retry is deliberately left out. Once the queue removes the burst, the
failures that remain (a missing branch, a broken repository) are real, and
retrying them would only delay the signal.

### 10. Showing a waiting workspace

With one slot, a workspace can wait 20–30 minutes. Today every NEW workspace
shows "Setting up workspace" (`deriveLifecycleReason`,
`src/shared/workspace-status-reason.ts:156`), so a waiting workspace would look
like a stuck setup with an empty log. Waiting gets its own status.

**The data.** Add one raw projection field, `initQueuePosition: number | null`,
to `src/shared/workspace-projection-fields.ts` in a new `initQueue` field group.
It is the number of waiters ahead of this workspace, `0` when it is next, and
`null` when the workspace is not waiting. It is in-memory only: no database
column and no backup change. After a restart, reconciliation queues NEW
workspaces again and the field is filled from the new queue.

**Who writes it.** The pool exposes `onChange(listener)` and calls it after
every enqueue, acquire, release and cancellation, with `snapshot()` as the
argument. The snapshots orchestration (`src/backend/orchestration/snapshots/`),
which owns writes to the store, subscribes and upserts `initQueuePosition` for
every waiter whose position changed, and `null` for the workspace that just
acquired a slot. The `initQueue` group has its own clock, so these updates never
race the `workspace` group's status writes. With priority, a position can go
**up** when an interactive workspace joins ahead; the display just follows the
number.

**The status reason.** `deriveLifecycleReason` gains one case before
`SETTING_UP`:

| Lifecycle    | `initQueuePosition` | Code                | Label                                                              |
| ------------ | ------------------- | ------------------- | ------------------------------------------------------------------ |
| NEW          | `0`                 | `WAITING_FOR_SETUP` | "Waiting to set up (next)"                                         |
| NEW          | `n > 0`             | `WAITING_FOR_SETUP` | "Waiting to set up (_n_ ahead)"                                    |
| NEW          | `null`              | `SETTING_UP`        | "Setting up workspace" (unchanged: not queued in this process yet) |
| PROVISIONING | any                 | `SETTING_UP`        | "Setting up workspace" (unchanged)                                 |

`WAITING_FOR_SETUP` maps to the same Kanban column as `SETTING_UP`
(`src/shared/kanban-column-projection.ts`) so cards don't jump columns, uses a
neutral tone rather than `working`, and joins the client's
`workspace-status-reason-display.ts` list. Copy follows the
[copy guide](../architecture/client-copy.md). The setup logs panel shows
"Waiting for another workspace to finish setting up" instead of an empty log
while the field is non-null.

**What the parent agent sees.** `spawn_child_workspace` already returns once the
child is created. Its result text adds the queue position when the child is
waiting, e.g. "Created child workspace _X_. It is waiting to set up (2 ahead);
its first task starts when setup finishes." The parent can still message the
child at once (messages queue on the child's session), and section 9's failure
notification tells it if setup fails. Live position updates to the parent are
not added: there is no child-status tool to carry them, and polling one would
spend the parent's turns.

### 11. Event automation workspaces

Event automations create workspaces through their own initializer. If it stayed
outside the pool, an automation could run `git fetch` / `worktree add` in a
repository at the same moment as a queued child: the reported failure. It
therefore waits for a `background` slot like a child workspace. That initializer
is more heavily fenced than the ordinary one (see
[event run guide](../../src/backend/orchestration/agents/event-run/AGENTS.md)),
so four points need care.

**Acquire before the setup deadline starts.** The 15-minute
`eventWorkspaceSetup` deadline is durable: `EventRunLaunch.initialize`
(`event-run-launch.orchestrator.ts:108`) records `setupStartedAt` when it moves
the run's preparation to `SETUP`, and passes
`deadlineAt = setupStartedAt + 15 min`, which recovery reuses. Acquiring the
slot inside the initializer would count queue time against setup. The launch
orchestrator therefore acquires the slot **before** it records `SETUP`, and the
deadline then measures only setup. The slot is released when
`initializeEventWorkspaceWorktree` returns, whatever its result: the event
initializer starts no agent, so section 2's release point does not apply. The
caller's later dispatch never holds a slot.

**Waiting is cancellable and leaves no physical work.** `acquire` takes the
launch's `AbortSignal`. If the run is stopped, loses its lease or is superseded
while waiting, the waiter leaves the queue and the launch ends with cleanup
`CONFIRMED`: no worktree, script or process exists yet. `physicalStage` stays
`false` while waiting, so nothing reports physical work in progress.

**Ownership must outlive the wait.** A waiting run keeps its claim. The
implementation must confirm that the event consumer keeps renewing the run's
lease while the launch is waiting, and that a waiting run still counts against
the automation concurrency limit
([admin settings](../admin-settings.md#current-event-automation-limits)), so a
burst of events cannot queue unbounded runs.

**Restart while waiting.** A run waiting for a slot has not recorded `SETUP`, so
recovery finds no physical-work evidence for it and can relaunch it under the
existing rules, without the "unknown cleanup" path.

An automation's workspace is NEW while it waits (the initializer moves it to
PROVISIONING only in `eventWorkspaceInitService.start`), so section 10's waiting
status applies to it unchanged.

## User-visible behavior

- `spawn_child_workspace` and workspace creation return as quickly as before. A
  child that has to wait says so in the tool result.
- A waiting workspace shows "Waiting to set up (_n_ ahead)" on its card, in the
  sidebar and in the setup logs panel, and switches to "Setting up workspace"
  when it gets the slot.
- Children become READY one after another instead of all at once (or not at
  all). Ten children at about 2–3 minutes each take roughly 20–30 minutes in
  total; that is the price of never running two setups together.

## Alternatives considered

| Alternative                                                         | Why not                                                                                                                                                                                                   |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Make the launch itself wait (await init in `spawn_child_workspace`) | Blocks the parent's tool call for minutes per child and does not bound initializations started from other sources                                                                                         |
| Persistent queue table or a `QUEUED` status                         | NEW already marks "not yet provisioning" durably, and reconciliation already resumes it. A new status touches the state machine, Kanban, filters and backups for no extra guarantee                       |
| A `jobRunner` job that drains NEW workspaces                        | Polling adds latency even when slots are free. The job runner is sequential by design, and coupling launch latency to a poll interval is a regression                                                     |
| Per-project limit instead of a global one                           | Children can target different projects, and CPU, memory and agent startup are machine-wide. A global limit matches the stated requirement                                                                 |
| Only a per-repository Git mutex                                     | Fixes the lock collisions but not setup-script or agent-startup overload                                                                                                                                  |
| Release the slot at READY                                           | Simpler, but a project with no setup script becomes READY within seconds, so N agent processes would still start together. Holding the slot through `startSession` costs at most about 2 minutes per slot |

## Follow-ups

- **Per-repository Git serialization.** With `K = 1` and every initializer in
  the pool, no two Git setups overlap. If `K` is ever raised, a per-`repoPath`
  mutex around the fetch and `worktree add` steps in `gitOpsService` would keep
  the lock collisions away. It belongs to the workspace capsule and can ship
  separately.
- **User-facing setting** for the limit in admin settings, if the environment
  value proves too hidden.

## Implementation outline

The design doc and all the steps below ship together in one pull request.

1. `workspace-init-slots.ts` and its tests. Cover FIFO, priority, the limit,
   idempotent release, release when the task throws, and a limit change taking
   effect on the next acquire.
2. Add `WORKSPACE_INIT_CONCURRENCY` to the config schema and `configService`.
3. Wire the pool into `runWorkspaceInitialization` and
   `startDefaultAgentSession`. Thread `priority` through
   `WorkspaceInitializationOptions` and the launch orchestrator.
4. Acquire a slot in the READY-with-warning rerun in `init.trpc.ts`.
5. Add the reconciliation pending check and its bridge method in
   `domain-bridges.orchestrator.ts` / `app-context.ts`.
6. Notify the parent when a child's initialization ends FAILED.
7. Waiting status: the `initQueuePosition` field and `initQueue` group, the
   pool's `onChange`, the snapshots subscriber, `WAITING_FOR_SETUP` in the
   status reason, Kanban mapping and client display list, the setup logs panel
   text, and the queue position in the `spawn_child_workspace` result.
8. Event launches: acquire a `background` slot in `EventRunLaunch.initialize`
   before recording `SETUP`, pass the launch signal to `acquire`, release when
   `initializeEventWorkspaceWorktree` returns, and confirm lease renewal and
   capacity accounting while waiting.
9. Add these invariants and their tests to the workspace-lifecycle `AGENTS.md`,
   and the event invariant to the event-run guide:
   - At most `K` initializations, ordinary or event, are provisioning at once.
   - A waiting workspace stays NEW.
   - The slot is released before the first dispatch.
   - Reconciliation never queues a pending workspace twice.
   - A child whose initialization fails notifies its parent once.
   - An event run's setup deadline starts after it acquires a slot, and a run
     aborted while waiting ends with confirmed cleanup.

## Verification

- Unit: the pool tests above.
- Orchestrator tests, following `workspace-init-startup-order.test.ts`. Start
  two initializations with a setup pipeline stubbed to block, then check:
  - Only one reaches PROVISIONING, and the second stays NEW until it releases.
  - A failure releases the slot.
  - The slot is released before `tryDispatchNextMessage`.
  - A workspace archived while waiting ends as a no-op.
  - An interactive launch overtakes waiting child launches.
  - A failed child initialization sends its parent one notification, and a
    failed notification leaves the child FAILED.
- Reconciliation test: a pending NEW workspace is not passed to
  `initializeWorktree`.
- Waiting status: status-reason unit cases for the table in section 10; a
  snapshot test that positions update on enqueue, acquire, release and an
  interactive arrival, and clear on acquire; the snapshot field contract test
  extended to the new field; and a Storybook story for a waiting card.
- MCP test: `spawn_child_workspace` reports the queue position for a waiting
  child and omits it for one that starts immediately.
- Event tests, in `src/backend/testing/event-launch-queue.integration.test.ts`:
  an event launch waits while a child holds the slot and records
  `setupStartedAt` only after acquiring it; aborting it while waiting leaves the
  queue with cleanup `CONFIRMED` and no worktree; its slot is released on READY,
  failure and timeout; a waiting run keeps its lease.
- Manual reproduction, before and after, using
  [verify-in-app](../recipes/verify-in-app.md): from a parent workspace in this
  repository (which runs `pnpm install` on setup), spawn eight children. Before
  the change, record the failures (Git errors, setup timeouts, agent start
  failures) and confirm they match the problem statement. After it, all eight
  should reach READY with a running agent, never more than one in PROVISIONING.

## As built

The implementation follows the sections above, with these departures:

- **Where the pool lives.** The pool and the per-workspace tails it complements
  moved to `workspace-lifecycle/init-queue/`, which has its own guide. The
  single `InitializationSlotPool` is private to `workspace-init-queue.ts`.
  Callers use `workspaceInitQueue` (`acquire`, `snapshot`, `onChange`),
  `getWorkspaceInitQueuePosition` and `isWorkspaceInitializationPending`, all
  re-exported from `workspace-init.orchestrator.ts`. The `no-service-singleton`
  lint rule rejects an exported module-level `new`.
- **`initQueuePosition` is store-managed**, like `waitingSince`, not a raw
  projection field with its own group clock. Only
  `WorkspaceSnapshotStore.publishInitQueuePosition` writes it. The store keeps a
  position published before the entry exists and applies it when the entry is
  created; it never creates, revives or touches an archiving entry. The
  publisher is `init-queue-publication.orchestrator.ts`, subscribed by the event
  collector.
- **Positions over HTTP.** The setup logs panel reads
  `workspace.getInitStatus.initQueuePosition`, and `workspace.createChild`
  returns it for `spawn_child_workspace` (worded in
  `src/backend/mcp/spawn-child-result.ts`). `getWorkspaceInitQueuePosition`
  reports a pool waiter's index, and counts a launch registered with
  `expectWorkspaceSlotRequest` (queued in its tail, not yet asking) as last in
  line unless the pool would grant it at once. It reports nothing for a
  workspace whose turn runs after its slot was released.
- **Waiting is shown in any lifecycle.** A retry that enters PROVISIONING before
  it queues (section 6), or a READY workspace whose setup rerun waits, shows
  `WAITING_FOR_SETUP` and the setup log's waiting text whenever it has a
  position, not only while NEW.
- **Lock order.** Every initializer takes its slot inside its workspace's tail.
  The event launch passes `initializeEventWorkspaceWorktree` an admission
  (`signal`, `admitted`): the slot is acquired in the tail, then `admitted`
  records SETUP and returns the deadline. The admission is required, so no event
  initialization bypasses the queue. The `slot` option of
  `enqueueWorkspaceInitializationTask` is gone.
- **`getInitStatus.initPending`** reports a queued or running initialization, so
  the setup log keeps polling a READY workspace whose retry has left the queue
  but not yet turned PROVISIONING. A working or starting agent keeps its own
  status reason over a queued setup rerun.
- **Configuration.** `WORKSPACE_INIT_CONCURRENCY` is read by
  `configService.getWorkspaceInitConcurrency()`, outside `SystemConfig`, like
  the release-check settings.
- **The parent notice is not awaited.** Delivery can wake the parent's turn, and
  that turn must never wait on the failing child's slot.
- **Module splits.** `fireLifecycleNotification` moved to
  `workspace-lifecycle-notification.ts` (still re-exported from
  `workspace-children.orchestrator.ts`) so the init cleanup can call it without
  an import cycle, and the initial-message helpers moved to
  `workspace-init-initial-message.ts` to keep the orchestrator under the file
  length limit.
- **The READY-with-warning rerun** is still awaited by its request, which now
  includes its wait for a slot, at `interactive` priority. The slot covers its
  setup scripts only and is released before the queued-message dispatch, which
  can run a whole agent turn.

## Decisions

1. **Agent startup holds the slot.** The slot is released once the default
   session has started, not at READY, and never held through the first turn.
2. **A child's failed initialization notifies its parent.** There is no
   automatic retry.
3. **Workspaces a person creates or retries go first.** They take the
   `interactive` line; child, periodic-task and reconciliation initializations
   take the `background` line, and each line is FIFO. Event automation
   workspaces also take the `background` line.
4. **The limit is a configuration value.** `WORKSPACE_INIT_CONCURRENCY`, read
   through `configService`, defaults to 1 (one workspace sets up at a time). An
   in-app setting remains a follow-up; the pool reads its limit through a
   function, so adding one later does not change the pool.
5. **Waiting is visible.** A queued workspace shows "Waiting to set up (_n_
   ahead)" in the app, and the parent agent learns the position from the
   `spawn_child_workspace` result.
6. **Event automation workspaces share the queue.** Their 15-minute setup
   deadline starts when they get the slot, so queue time never counts against
   it.
