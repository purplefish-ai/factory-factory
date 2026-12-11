# Session lifecycle module

Starts, stops, retries and tears down session runtimes. The
[capsule guide](../../AGENTS.md) covers the capsule, and `../../modules.ts`
describes this module in one line. This guide covers a stored provider
conversation that cannot be resumed, startup eligibility and the fences
per-session work uses. Bare file names below are in this directory; paths that
start with `src/` are from the repository root.

## Owns, and does not own

For a failed resume, the module owns reconciling the replacement conversation:
archiving the transcript seen so far, writing the new provider identity with its
audit, and resetting provider history. It does not own:

- Loading the stored conversation and deciding whether a new one may replace it:
  `../acp/acp-client-factory.ts`. Buffering startup events, keeping the
  candidate runtime hidden and calling back through
  `onProviderIdentityRollover`: `../acp/acp-runtime-supervisor.ts`.
- The compare-and-set write itself: `rolloverProviderIdentity` in
  `../data/session.repository.ts`, over
  `../../resources/agent-session.accessor.ts`.
- The closed-session archive: `../archive/`.
- Dropping replayed history the transcript already holds: `../events/`.

## Invariants

- Opening history from a provider attaches the selected conversation in the
  workspace's current worktree. The first attach preserves the native model,
  applies the workspace access preset, and fails if the conversation cannot be
  loaded. It sends no prompt or queued workspace notifications. A pending
  reservation stays hidden and cannot start through ordinary session entry
  points. A live backend owns its reservation. A retry of an abandoned or
  released reservation gets a new row ID only after checking capacity. Failed
  and abandoned reservations free their slots. PID liveness is conservative if
  the operating system reuses a dead owner's PID.
  `src/backend/trpc/session.router.test.ts`,
  `../../resources/agent-session-slots.integration.test.ts`.
- A replacement conversation is started only when an active Claude start cannot
  load its stored conversation, and is reported as `resume_fallback` with
  `load_failed` or `load_unsupported`; a Codex session, a start that requires
  the existing conversation (background delivery) and browsing fail instead, and
  a Codex conversation another client holds fails with advice to release it.
  `../acp/acp-client-factory.test.ts`,
  `../acp/acp-runtime-manager.browsing.test.ts`.
- A replacement runtime stays hidden from runtime lookup until its identity is
  reconciled; a failed archive or identity write, a stop, a shutdown or an
  external kill during reconciliation terminates it, keeping the old transcript
  and identity unless the identity write had already committed, in which case
  the new identity stays for the next start.
  `../acp/acp-runtime-supervisor.creation.test.ts`,
  `session-provider-identity.service.test.ts`.
- Reconciliation archives the transcript seen so far as a closed session (none
  when it is empty) before clearing it, then writes the new identity, its
  configuration snapshot and a `providerIdentityRollovers` audit entry
  (incarnation, reason, both identities, archived message count) in one
  compare-and-set against the identity, metadata and update time it read.
  `session-provider-identity.service.test.ts`,
  `../../resources/provider-identity-rollover.integration.test.ts`.
- After a rollover, a history read begun under the old identity is discarded and
  the history retry cooldown starts afresh.
  `session-provider-identity.service.test.ts`.
- Startup buffers provider events only up to a fixed bound; overflow cancels the
  start and terminates the candidate instead of installing a runtime with a
  truncated transcript, and a later start may retry.
  `../acp/acp-runtime-supervisor.creation.test.ts`.

- Explicit names are saved locally before trusted-local provider title writes.
  `session-title-synchronizer.ts` serializes those writes per session. A timeout
  returns to the caller while retaining the in-flight write's queue position and
  update admission until it drains. An idle rename initializes a scoped control
  connection without opening a provider session.

## Hazards

A runtime stays `starting` until its startup owner finishes configuration and
persistence, even once the provider handle is live: a live process with no
prompt is not evidence of idle, and dropping that phase moves a new workspace to
Waiting before its first turn (`session-lifecycle-gate.ts`).

Two backends that share `BASE_DIR` or `DATABASE_PATH` share session ownership,
so a development backend run beside the main one needs its own.

## Fences

Per-session work captures a token and re-checks it after each await. Pick the
narrowest fence that matches what the work must yield to.

| Fence                                                      | Owner                                                        | Fences                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Lifecycle generation (`isGenerationCurrent`)               | `SessionLifecycleGate`                                       | Prompts, initial sends and event-owned work vs. stop, shutdown or an unestablished startup lease ending |
| Stop-only fence (`hasStopSince`)                           | `SessionLifecycleGate`                                       | Queue dispatch, steering and mail retries vs. explicit stop or shutdown only                            |
| Stop and shutdown reservations (`isSessionStopping`)       | `SessionLifecycleGate`                                       | Concurrent stops; startup and dispatch while a stop is in flight                                        |
| Startup lease (`establishStartup`, `assertStartupAllowed`) | `SessionLifecycleGate`                                       | Startup continuations after a stop                                                                      |
| Supervisor stop generation                                 | `AcpRuntimeSupervisor`                                       | In-flight client creation vs. any runtime stop, including ungated ones                                  |
| Runtime incarnation and current handle                     | `AcpRuntimeSupervisor`                                       | Events, exits and prompt timeouts from a replaced process                                               |
| Observed-stop ownership (`canStopTarget`)                  | `AcpObservedStop`                                            | Physical stop or cleanup of a replaced handle or provider source                                        |
| Prompt readiness and configured handle                     | `AcpPromptReadiness`                                         | Prompts and config writes before configuration completes or after replacement                           |
| `SessionCallerGuard`                                       | The caller (orchestration retry authority)                   | Dispatch, config and prompts vs. loss of the caller's authority                                         |
| `EventSessionFenceError`                                   | `EventSessionAuthority`                                      | Event-initial delivery and late durable writes vs. cancel, close or ownership change                    |
| `WorkspaceInitFenceError`                                  | `src/backend/lib/`                                           | Dispatch vs. workspace initialization policy (message stays queued)                                     |
| Event-owned work windows                                   | `EventOwnedWork`                                             | Work proofs vs. a later prompt, pending request, or stop and restart                                    |
| Dispatch claim token                                       | `SessionDispatchClaim`                                       | Concurrent dispatch per session; stale releases                                                         |
| Notification dispatch and mail wake claims                 | `SessionNotificationDeliveryService`                         | Duplicate or quarantined notification sends; stale wake settles                                         |
| PR delivery tokens                                         | `SessionBackgroundDeliveryService`                           | Queued PR updates from an old binding revision                                                          |
| Resume fence                                               | `sessionResumeFences`                                        | User resume and input submission vs. user stop or runtime failure                                       |
| Config commit token and mutation queue                     | `SessionConfigCommitAuthority`, `SessionConfigMutationQueue` | Superseded config commits; config edits across runtime replacement                                      |
| Store guard (`captureStoreGuard`)                          | `SessionDomainService`                                       | Dispatch and steering writes into an evicted or replaced store                                          |
| Provider history fence                                     | `SessionDomainService`                                       | History replay after store replacement, suspension or provider change                                   |
| Application update admission                               | `applicationUpdateAdmission`                                 | New dispatch and starts once an update closes admission                                                 |
| Workspace activity generation                              | `markSessionRunning` (workspace capsule)                     | A stale idle mark clearing a newer run                                                                  |

## Map

- `session-runtime-exit.coordinator.ts`: the runtime event handlers, including
  `onProviderIdentityRollover`, which writes buffered output before reconciling.
- `session-provider-identity.service.ts`: reconciliation.
- `session-termination.coordinator.ts`: stops, and suspending an idle session
  ([not stopping it](../../../../../../docs/decisions/2026-12-08-idle-sessions-are-suspended-not-stopped.md)).
