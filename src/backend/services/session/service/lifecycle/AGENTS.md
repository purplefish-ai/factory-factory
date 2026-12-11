# Session lifecycle module

A failed resume's rollover spans modules: `../acp/acp-client-factory.ts` decides
whether a new conversation may replace the stored one,
`../acp/acp-runtime-supervisor.ts` buffers startup events and keeps the
candidate hidden, and `session-provider-identity.service.ts` reconciles the
identity.

## Hazards

Two backends that share `BASE_DIR` or `DATABASE_PATH` share session ownership,
so a development backend run beside the main one needs its own.

A runtime stays `starting` until its startup owner finishes configuration and
persistence, even once the provider handle is live: a live process with no
prompt is not evidence of idle, and dropping that phase moves a new workspace to
Waiting before its first turn (`session-lifecycle-gate.ts`).

## Fences

Per-session work captures a token and re-checks it after each await. Pick the
narrowest fence that matches what the work must yield to.

| Fence                                                      | Owner                                                        | Fences                                                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Lifecycle generation (`isGenerationCurrent`)               | `SessionLifecycleGate`                                       | Prompts, initial sends and event-owned work vs. stop, shutdown or an unestablished startup lease ending |
| Stop-only fence (`hasStopSince`)                           | `SessionLifecycleGate`                                       | Queue dispatch, steering and mail retries vs. explicit stop or shutdown only                            |
| Stop and shutdown reservations (`isSessionStopping`)       | `SessionLifecycleGate`                                       | Concurrent stops; startup and dispatch while a stop or runtime stop is in flight                        |
| Startup lease (`establishStartup`, `assertStartupAllowed`) | `SessionLifecycleGate`                                       | Startup continuations after a stop                                                                      |
| Supervisor stop generation                                 | `AcpRuntimeSupervisor`                                       | In-flight client creation vs. any runtime stop, including ungated ones                                  |
| Runtime incarnation and current handle                     | `AcpRuntimeSupervisor`                                       | Events, exits and prompt timeouts from a replaced process                                               |
| Observed-stop ownership (`canStopTarget`)                  | `AcpObservedStop`                                            | Physical stop or cleanup of a replaced handle or provider source                                        |
| Prompt readiness and configured handle                     | `AcpPromptReadiness`, `../acp/acp-configured-handle.ts`      | Prompts and config writes before configuration completes or after replacement                           |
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

An idle session is suspended, not stopped
([why](../../../../../../docs/decisions/2026-12-08-idle-sessions-are-suspended-not-stopped.md)).
