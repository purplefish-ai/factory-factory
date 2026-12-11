# Event automation orchestration

This directory owns the event runtime's jobs, the order of each pass and how the
runtime stops, and the provider wiring behind the agent-definition capsule's
ports (GitHub reads, the classifier, Slack context and sockets), source
discovery and draft validation.

`event-run/` owns one run's launch order, the in-process tasks that hold
committed claims, the rule for when a child workspace is at rest, and the
stop-and-prove step of recovery. Its integration tests that span directories
live in `src/backend/testing/` as `event-*.integration.test.ts`.

Why:
[draft validation is a POST mutation](../../../../docs/decisions/2026-11-14-draft-validation-is-a-post-mutation.md).

## Event-run invariants

The `event-*.integration.test.ts` suites assert the behaviour; these are the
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
