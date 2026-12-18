# Durable human prompts

Approved for implementation planning on 2026-12-17 against `eb4b3b7f7`.
Addresses [#3358](https://github.com/purplefish-ai/factory-factory/issues/3358)
and
[architecture task 3.4](../plans/2026-11-27-architecture-consolidation.md#task-34-accepted-prompts-are-durable-design-gate-g1-needs-a-step-plan).

## The promise

**Queued means Factory Factory has the instruction and permission to execute
it.** Closing the tab, losing a socket, updating the app or restarting the
backend changes neither fact. A user can leave. Eligible work proceeds without
another click. The user can always find the instruction or its disposition until
they deliberately delete its history.

A restart changes what we know about a live process. It does not change what the
user asked for. The same decision rule applies after a timeout in a healthy
server.

Consider two messages in one session. A says “run the migration” and B says
“deploy”. Here they belong to separate turns.

| Durable facts when the dispatcher next runs           | Decision                                                                                        |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A and B are queued and the session is eligible        | Dispatch in order under normal batching rules.                                                  |
| A finished, B is queued                               | Dispatch B. A never runs again.                                                                 |
| A is still running in a verified runtime              | Wait for its normal turn boundary. B remains visible.                                           |
| A might have reached the provider and we lost contact | Show A as delivery unknown. Keep B visible and paused in this session. Other sessions continue. |
| A provably never crossed the provider boundary        | Keep A ahead of B and retry under normal policy.                                                |
| A was received but its turn failed                    | Show the failed turn. Apply ordinary turn failure policy to B. Never automatically repeat A.    |

If A and B instead went in one provider call, they share its delivery evidence.
A queue orders instructions. It does not guarantee business dependencies or
success of earlier actions.

**Decision. When delivery of a human instruction is uncertain, pause further
sends in that session until the uncertainty is resolved.** Later messages remain
visible and cancellable. Other sessions continue. An idle runtime alone cannot
clear the hold. In the example above, B could otherwise deploy without the
expected migration.

## The model and its owners

One **submission** represents one accepted human instruction. One **attempt**
records a planned call to a provider, possibly containing several submissions.
One **turn** represents agent execution. Steering can add a submission to an
existing turn. These relationships rule out one universal message status.

| Fact                                                         | Sole authority                                           | Other components may                                            |
| ------------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------- |
| Draft and submission awaiting acknowledgement                | Browser composer, scoped to a session and draft revision | Display it and look up its outcome by ID                        |
| Accepted contents, order, cancellation and queue membership  | Session domain through its durable store                 | Ask to admit, cancel or steer. Display committed revisions      |
| Workspace readiness, archive and permission to start work    | Workspace lifecycle and existing authorization policy    | Supply current eligibility to the session dispatcher            |
| Selection, claim and outcome of a send                       | Session dispatcher through the session store             | Wake it or submit evidence tied to an attempt                   |
| Provider receipt and termination evidence                    | Provider adapter observing the specific call and runtime | Record that evidence through the dispatcher                     |
| Live execution and process ownership                         | Session runtime and lifecycle                            | Observe, interrupt or establish that a prior runtime has exited |
| PR events, mail acknowledgement and automation run ownership | Each existing source domain                              | Contribute work to an eligible turn and consume its result      |

The session store is the only writer of human delivery state. The dispatcher is
the only authority to initiate delivery of these submissions. The transcript,
queue count, sidebar, browser cache and WebSocket events are projections. A
projection cannot grant permission to send, discard or retry anything.

## Durable facts

Use the existing SQLite database. Use the smallest set of records that answers
these questions.

- **What did we accept?** A unique `(sessionId, messageId)`, immutable
  normalized text, ordered attachments including recoverable bytes, original
  settings and voice mode, submission fingerprint, acceptance time and immutable
  queue sequence. Store a separate revision for later authorized settings edits.
  Resolve the current account, binding and permissions before sending. Never
  silently redirect work to another conversation or account.
- **What can happen next?** A queued submission is eligible for selection. A
  claimed submission references its current attempt. Settled submissions retain
  their outcome, including cancellation, rejection after admission or a
  deliberate decision to leave an uncertain send closed. Derive sending and
  uncertainty from the attempt instead of maintaining two independent state
  machines. Store retry deadlines and explicit holds when they affect
  eligibility. Queue position is derived.
- **What might we have sent?** Persist the attempt ID, mode (turn or steering),
  ordered final member IDs and revisions, originating owners, effective
  settings, content identity, provider conversation and runtime identity,
  dispatch generation, and evidence. Freeze the exact bytes or immutable
  references needed to explain the send. Record the attempt immediately before
  invoking the provider. Its existence alone means a send is possible. A live
  call with an owner is in progress. Losing the owner without conclusive
  evidence leaves delivery unknown.
- **What can we forget?** Release delivery-only payload copies when no queue,
  attempt, unresolved decision or transcript depends on them. Retain enough
  identity and outcome to reject stale replays for the life of the session. Keep
  the workspace's initial submission identity through session replacement and
  setup retries. Unresolved work never expires by age. Explicit deletion revokes
  dispatch first, then removes its private data. Never log prompt bodies or
  attachment bytes.

## Admission is the handoff

1. The composer freezes the destination, identity and original payload before
   asynchronous attachment work. Keep a recoverable pending copy before clearing
   that draft revision. A later response cannot erase a newer draft. Browser
   storage loss before acknowledgement is outside the server guarantee.
2. Serialize admission per session. Look up the identity before checking
   capacity. Identical retries return the recorded disposition, even when the
   queue is now full. Reusing an ID with different content is a conflict.
   Identical text under a fresh ID is intentional new work.
3. In a single database transaction, validate current eligibility for admission,
   reserve order and capacity, save the submission and attachment bytes, and
   apply the durable human follow-up that reopens the workspace when applicable.
   Compose those writes through their owners. Roll back together on failure.
   Publish sidebar changes after commit. Keep the existing 100-message waiting
   limit. Rebuilding projections never readmits or truncates accepted work.
4. Only after commit may **any** observer see acceptance. This includes queue
   deltas, snapshots, replay, direct replies and duplicate submissions. A lost
   acknowledgement is a lookup by ID. A publication failure never retracts a
   committed submission. The client may drop its pending copy once it sees that
   committed disposition.

Today
[enqueue](../../../src/backend/services/session/service/store/session-domain.service.ts)
publishes the queue before
[the handler](../../../src/backend/services/session/service/chat/chat-message-handlers/handlers/queue-message.handler.ts)
finishes admission. Moving only the explicit acknowledgement leaves the early
publication bug in place. Collapse the two composer clear paths into one
handoff. Use keyed admission for all new clients. The current direct
`user_input` API has no ID and no in-tree sender. Retire it at the protocol
version change and reject legacy frames with an explicit upgrade error before
any provider effect.

**Reconnect is a lookup.** Remove blind WebSocket buffering and replay for human
sends. Keep a per-ID pending copy outside the active composer and check the
authoritative disposition when acknowledgement is lost. If there is no record,
retain the content and ask before sending. The server might have restored a
backup that predates an actual send. Treat a missing result as unknown, even
when the server is healthy. Require a fresh explicit action against the current
session, warn about possible duplication and never retarget silently. Recheck
the original ID transactionally before admitting a replacement so a late
original can be returned instead. Reject stale frames from the prior connection
or authority generation. An accepted ID already in the database always wins over
a retry.

The client submits with the session's current admission generation. Rotate it on
explicit stop, revocation and restore, using a fresh unpredictable value on
restore. Ordinary backend restarts leave it unchanged. Reject a new submission
carrying an obsolete generation before it can reopen the workspace. A deliberate
new submission after a stop uses the new generation. An authorized retry of an
existing ID can still retrieve its outcome.

**First messages** use the same admission rules. Session creation with initial
text creates both atomically. For a workspace whose session does not exist yet,
persist a unique initial instruction with the creation request, including
attachment bytes and any inputs needed to resolve an issue-derived prompt. Bind
it once to the intended session and freeze the resolved payload before
readiness. Retry setup looks up the original identity first, including terminal
outcomes. It cannot mint a second initial submission. Session replacement never
silently retargets an accepted message. Creation metadata remains provenance.
Remove the in-memory publication guard and the browser-load dependency.

## One reconciliation rule

On admission, startup, turn completion, configuration or policy change, and
scheduled retry, run the same dispatcher. A bounded periodic scan catches missed
signals. Query durable candidates across sessions, including sessions with no
open browser or in-memory store. A blocked session cannot starve others. Use the
existing sequential job runner for scanning and existing dispatch coordination
for execution. Do not hold a database transaction across provider I/O.

1. Establish exclusive authority over the session and confirm no competing
   runtime. Check workspace readiness, archive state, manual holds, permissions,
   active turn, retry deadline and unresolved delivery. Starting the backend
   grants no new authority. A stale process ID or timed-out lease alone proves
   neither exit nor non-delivery.
2. Select a FIFO prefix. Preserve current human priority over pending PR
   updates, standalone slash commands, compatible batching and the last human's
   effective settings. Freeze settings only after applying any acknowledged
   per-field edits. A stale selection must be rebuilt before claiming. Explicit
   steering can select a particular queued message. Keep preparation
   cancellable. Revalidate the selected revisions and owner after asynchronous
   work.
3. In one transaction, claim the exact surviving members and record the attempt
   before the external call. Cancellation, ordinary dispatch and steering
   compete for the same submission revision. Only one wins. Recheck the runtime
   generation immediately before invoking the adapter. Never initiate two
   ordinary turns concurrently in one session.
4. Record evidence against that attempt and settle its human members together.
   Match late evidence to the original attempt. A stale worker cannot initiate a
   new send or overwrite a newer decision. Publish the resulting projection
   after commit. Failure to persist an outcome leaves the original attempt in
   place.

| Evidence                                                                                            | Consequence                                                                                              |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Local failure with proof that invocation never began, or explicit provider refusal before injection | Release the affected claim. Retry transient errors at the original position or show a permanent failure. |
| Steering reports `injected`                                                                         | Consume the submission. The original turn still owns completion.                                         |
| Steering reports `promptRequired`                                                                   | The input was not injected. Retain its original place for normal delivery.                               |
| Correlated provider receipt or definitive terminal response                                         | Record receipt. Record turn success, failure or interruption separately.                                 |
| Timeout, lost response, failed evidence write, or crash after recording the attempt                 | Preserve uncertainty. No automatic replay of the attempt or individual members.                          |

The current
[ACP prompt controller](../../../src/backend/services/session/service/acp/acp-prompt-controller.ts)
can observe the send boundary and terminal outcome. Its ordinary call has no
Factory Factory idempotency key and may span the entire turn. Preserve timeout
escalation when adding observation. A local transcript entry, matching text,
missing history, a “busy” substring and an idle session are insufficient proof.
A crash just before the call can produce a false alarm. We accept that cost to
avoid repeating external effects.

## Authority, uncertainty and user actions

- **Cancel** conditionally settles a queued submission before acknowledging
  removal. If the attempt won, report that delivery may already be underway. An
  edit to queued text is a confirmed cancellation and a new submission. A queued
  settings edit updates the desired revision independently of the immutable
  submission fingerprint.
- **Stop session** retains the current user-facing semantics of stopping the
  runtime and clearing waiting work. Persist the stop boundary and cancel the
  queued set before acknowledging success. Reject new admissions while stopping.
  Once the runtime has stopped, close the human requests that were in flight
  when the user pressed Stop. Preserve their delivery evidence, including an
  unknown outcome, and never resend them. Earlier unresolved deliveries still
  require review. If termination is unconfirmed, keep the stop hold. If
  persistence fails, still interrupt the runtime for safety, block local
  dispatch and surface the failed stop. Routine teardown, idle suspension and
  shutdown never cancel accepted work.
- **Resolve uncertainty.** Seek correlated evidence first, including late
  receipts. Until resolved, hold subsequent sends in the same session, including
  background sends. Keep later work visible and cancellable. After confirming
  the prior runtime can no longer issue work, an authorized user can choose
  **Continue without resending** or **Send again** after a duplicate-effect
  warning. The first closes the hold and preserves the unknown outcome. The
  second creates fresh IDs for the human inputs, linked to the original and kept
  in their original order. Send them as a separate turn ahead of the waiting
  tail, after any older replacement turns. Keep the original acceptance sequence
  for audit. An explicit replacement inherits the original scheduling position.
  Resolve the affected group once, transactionally, using its current revision.
  Late proof may annotate the original. It never creates another send. Closing a
  hold proves nothing about what ran.
- **Multiple holds or a full queue.** Resolve the original turn before any
  uncertain steering calls, then handle steering in invocation order. A steering
  resend becomes a new turn. Never inject it into an unrelated active turn.
  Nothing dispatches until all human holds in that session are closed.
  Replacement inputs count against the same waiting limit. If the full
  replacement group cannot fit, leave the decision untouched and let the user
  cancel waiting items to free space or continue without resending.
- **Mixed calls** keep the existing
  [human and PR batching contract](../../../src/backend/services/session/service/dispatch/session-dispatch.service.test.ts).
  Record each participant's stable source identity before invocation. The
  existing PR and mail owners must bind their claims to the same attempt in the
  pre-send transaction or the batch cannot be sent. Those owners consult the
  attempt before retrying. A human-only decision cannot acknowledge or replay PR
  events or mail. Closing an uncertain mixed call suppresses automatic replay of
  the original members across owners, with the external facts still available
  for review. Explicit resend includes only the human inputs. Owners consume the
  recorded disposition idempotently. Failure to update an external projection
  cannot reopen the send. A blocked external source may be left out during
  preparation, as today.
- **Background-only calls** keep their existing owner-specific resolution rules.
  An unresolved PR receipt alone does not put a new human hold on the session.
  The PR or mail owner controls replay of its own work. No one may start an
  ordinary turn until the previous runtime is safely accounted for, regardless
  of source.
- **Archive, delete and changed authority** take precedence over dispatch.
  Archive blocks new sends and retains visible unsent history. Retain an
  explicit hold on unarchive until the user reauthorizes pending work. Delete
  invalidates the old session identity. A restore from an older database backup
  requires review of potentially stale work before enabling sends. A backup can
  predate a successful delivery.

## Approaches

**Recommended.** Give the session domain durable human submissions and share the
attempt protocol at the actual provider boundary. This replaces initial human
prompt delivery from creation metadata and the in-memory queue as independent
authorities. Preserve PR aggregation, workspace mail acknowledgement and
event-run leases. Reuse their existing evidence rules where they apply.

**Alternative.** A universal queue could centralize scheduling and use one
schema. It would also have to model coalesced mail wakes, repeatable human text,
marker-based PR evidence, and exclusive first turns of automation runs. Those
owners already enforce different invariants. Replacing them would broaden
migration risk without improving the human guarantee.

**Prior art.** The older `purplefish-ai/durable-chat-intent-dispatch` experiment
at `a4b81485a` separated accepted input from the actual call. Keep that
distinction. This proposal adds browser-independent progress, preserves unsent
work across unexpected exits, and requires a complete decision for mixed
batches. Treat the old code as reference only.

## What this simplifies

Delete the parallel path that consumes initial text on session load, the
process-local initial publication map and human retry decisions based on
in-memory submission options. Keep live caches only for rendering or
coordination. Replace unconditional queue clearing on runtime exit with explicit
owner decisions. Remove retry-by-error-string for a send that may have crossed
the provider boundary. Make pending admission, cancellation and duplicate reply
read the same durable facts. These deletions are part of the design's acceptance
criteria.

## Rollout and evidence

Safe unattended execution needs exclusive backend and runtime ownership,
including handling surviving agent processes. Verify these prerequisites from
architecture tasks 3.1 and 3.3 before enabling automatic dispatch across process
replacement. Until ownership is proven, the session remains visibly blocked.
Never infer authority from a missing in-memory client. Use the existing wire
compatibility checks for new states. Stop accepting work on an old instance and
drain or explicitly account for its volatile queue before upgrade. Legacy
creation metadata or provider history alone cannot justify replay. Downgrade
with outstanding durable work requires a compatible reader or a blocked
downgrade.

Use the existing
[pre-dispatch crash scenario](../../../e2e/sandbox/crash-points.spec.ts) as the
first acceptance test. Keep its reconnect assertions. Remove its
expected-failure marker when the prompt reaches the provider once. Add a
no-browser variant that closes the tab before restart and checks provider calls
before reopening it. Make the fake provider count calls independently of the
transcript. Cover the remaining boundaries with focused tests, reusing existing
suites.

| Boundary exercised                                                          | Required observation                                                                                                                      |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Before commit, after commit before acknowledgement, duplicate at capacity   | No premature public acceptance. The same ID produces one submission. A changed request conflicts.                                         |
| Queued behind a live turn, no viewers, process replaced                     | Contents, images, order and settings survive. Once eligible, the queued instruction advances without browser involvement.                 |
| A is uncertain, B is queued and the runtime goes idle                       | B stays visible and cancellable across restarts. Another session can send. Resolving A restores normal eligibility for B if still queued. |
| Crash on either side of the provider call or during settlement              | No blind resend. The same evidence yields the same decision with or without restart.                                                      |
| Competing cancel, steering, stop, stale worker or two reconcilers           | Exactly one claim wins. No confirmed cancellation is later sent, even after a stale client reconnects.                                    |
| Mixed batch, lost source acknowledgement, late evidence                     | Neither the call nor a member silently repeats. Other sessions continue.                                                                  |
| Setup retry, session recreation or replay of a previously cancelled message | No second first prompt, no resurrected work, no silent retargeting.                                                                       |

Success means every accepted instruction is accounted for. Exactly-once external
effects, full transcript storage, durable interactive permission callbacks and a
general-purpose job platform are outside scope. Physical table layout, indexes,
attachment storage format, scan cadence and batching of database reads are
implementation choices within these constraints.
