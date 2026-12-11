# Event run launch

The launch consumer that turns a claimed event run into a workspace and session,
with launch, resources, workspace initialisation, monitoring, child rest and
recovery. `src/backend/orchestration/agents/agent-runtime.orchestrator.ts`
creates it; the [parent guide](../AGENTS.md) covers its jobs.

## Owns, and does not own

This directory owns the order of one run's launch (resources, link,
initialisation unless a manual retry skips it, initial prompt), the in-process
tasks that hold committed claims (capacity, lease renewal, observation,
shutdown), the rule for when a child workspace is at rest, and the
stop-and-prove step of recovery. It does not own:

- The run queue, claims, leases, the delivery ledger and recovery records:
  `src/backend/services/agent-definition/`.
- Workspaces and worktrees: `src/backend/services/workspace/`; setup scripts:
  `src/backend/services/run-script/`; sessions, the initial prompt dispatch and
  interruption: `src/backend/services/session/`.
- The shared initialization queue and worktree resolution:
  `src/backend/orchestration/workspace-lifecycle/workspace-init.orchestrator.ts`.

## Invariants

The integration tests listed in the Map assert the behaviour; these are the
rules a change must keep.

- A retained launch origin without its live workspace or session blocks
  recreating it. Origins hold IDs and a versioned execution intent, never
  credentials.
- Once a run's execution intent and Codex account are frozen, recovery reuses
  them and never reads current defaults, and a frozen account that is disabled,
  missing or signed out fails instead of falling back.
- An event-owned session keeps a durable initial-prompt fence; no queue path
  (reset, retry, manual resume, steering, direct startup, configuration edits)
  removes it, and a session whose delivery authority is missing is blocked.
- `launchPreparation` records SETUP or STARTUP before physical work. Once
  delivery is SENDING or ACCEPTED, automatic recovery never resends; only an
  explicit Retry rotates to a new attempt.
- SENDING is persisted before the provider call. ACP v1 has no idempotency key,
  so transcript rows, live activity and replay are never acceptance evidence,
  and unknown provider history never proves non-delivery.
- Recovery never infers a safe reinitialization from PROVISIONING alone.
  Persisted PIDs never grant process ownership and are never signalled.
- Setup cleanup is CONFIRMED only by positive absence on disk and in Git.
  UNKNOWN cleanup forbids retry and automatic capacity release.
- A strict stop is proven only by observing the owned process group disappear;
  adapter exit, acknowledgements, a missing handle or an IDLE snapshot are not
  enough. That proof covers the local runtime, not remote or detached work. A
  run that did not complete needs that evidence: without it nothing authorizes
  retry, settlement or capacity release.
- Settlement is final and linearizes at its last synchronous live-token check;
  the database's asynchronous commit after it is a known gap, so the contract
  covers FF-tracked work only. A child that wakes later does not reopen the run
  and holds no capacity, so real concurrency can exceed the run limits.
  Monitoring never stops or archives a child workspace.
- A saved resolution does not restore lost live coverage: a restart between a
  retry's rotation and its startup can leave the new attempt unsent and blocked.
- Availability DTOs and retained history are explanatory reads, not execution
  permits.
- While its delivery authority is available, every run can reach a terminal
  state by a person's explicit Abandon without proof (`acceptUnprovenStop`); the
  agent keeps running in its workspace until someone stops it there.

## Map

- `event-run-consumer.orchestrator.ts`: committed claims, capacity, lease
  renewal, observation adoption, recovery reservation and shutdown.
- `event-run-launch.orchestrator.ts`: one claim from resources to the initial
  prompt, and the disposition of a failed launch. It waits for the shared
  provisioning slot before recording SETUP, so queue time never counts against
  the setup deadline and an abort while waiting has confirmed cleanup.
- `event-run-resources.orchestrator.ts`: freezes the execution settings and
  creates the workspace and session rows.
- `event-workspace-init.orchestrator.ts`: worktree, factory config and startup
  scripts, and cleanup of an unregistered worktree on failure.
- `event-run-monitor.orchestrator.ts`: one observation of a launched run: pull
  requests, child rest, interruption and settlement.
- `event-child-rest.orchestrator.ts`: whether a run's child workspaces are at
  rest.
- `event-run-recovery.orchestrator.ts`: inspection and the stop-and-prove step
  of Resolve, Retry and Abandon.
- Cross-directory tests, in `src/backend/testing/`: `event-launch`,
  `event-run-monitor`, `event-run-child-rest`, `event-run-pr-results`,
  `event-run-recovery` and `event-run-unproven-abandon`, each as
  `<name>.integration.test.ts`.
