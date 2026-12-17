# Durable Human Prompts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development or superpowers:executing-plans to
> implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for
> tracking.

**Goal:** An accepted human instruction survives loss of the browser or backend
and progresses without a viewer. Uncertain human delivery pauses only its
session.

**Architecture:** The session domain persists each submission once. The
dispatcher records one attempt per actual provider call, including all its
participants. Startup, normal progress and missed events feed the same
reconciliation rule.

**Tech Stack:** Node 26.14.0, pnpm 12.24.0, TypeScript, SQLite via Prisma, ACP,
React, Vitest and Playwright. Reuse the existing job runner and fake provider.

**Spec:**
[Durable human prompts](../specs/2026-12-17-durable-human-prompts-design.md),
approved against `eb4b3b7f7`. Read alongside
[#3358](https://github.com/purplefish-ai/factory-factory/issues/3358).

## Global Constraints

- Commit durable admission before **any** public queue, snapshot, replay,
  acknowledgement or workspace follow-up projection. Preserve the 100-message
  waiting limit. Deduplicate before testing capacity.
- No transaction spans provider I/O. Keep prompt bodies and attachment bytes out
  of logs. Never invent proof from elapsed time, a transcript, an idle process
  or an error string.
- A possible send never retries automatically. An unknown human send holds every
  later send in that session, including steering and background activity. Keep
  later inputs visible and cancellable.
- Startup alone changes neither authority nor disposition. Stop, archive,
  revocation, restore, delete and runtime teardown have distinct effects. An old
  worker must never start a new call.
- Keep current human priority, FIFO ordering, slash command isolation, mixed
  batching, explicit steering and effective settings. Keep automation's
  first-turn authority separate.
- Run from repository root at the pinned versions. Each task's test step names
  the failing case and expected assertions. Use real repository fixtures. Run
  the named command before and after the change. Verify the intended failure
  first and a passing suite afterwards. Run `pnpm check` on each proposed head.
  Stage only the task's files, inspect the diff and commit with the indicated
  subject. No change to a check threshold to get a pass.

## Review Focus

1. A lost acknowledgement meets a full queue or a restored database. An old
   browser must neither duplicate work nor erase the next draft (3, 9).
2. A batch changes while settings or images are prepared. A cancelled member
   must never leak into the actual provider call (5, 6).
3. An old adapter survives a backend crash, or its PID is reused. A fresh
   backend must neither send concurrently nor kill an unrelated process (2, 4).
4. An unresolved steering request and a lost PR receipt overlap. An idle runtime
   cannot clear a human hold or cause a second mail wake (7, 8).
5. A long turn, many blocked sessions or a missed wake must not strand work in a
   session nobody has open (11, 12).

---

## Review and release boundaries

Use separate agents and small PRs on disjoint files. Start 1, 2 and 3 together.
Schedule the upgrade gate in 0 alongside 1 and serialize changes to shared CLI
files with 2. Numbers identify review units. Each row can start once its listed
dependencies are ready.

| Work                               | Dependencies   | Where to review                                                                                     |
| ---------------------------------- | -------------- | --------------------------------------------------------------------------------------------------- |
| 0. Upgrade gate                    | None           | Independent PR. Older servers need the manual drain procedure.                                      |
| 1. Crash evidence                  | None           | Independent test PR. Keep the known failure until 12.                                               |
| 2. Backend ownership               | None           | Independent prerequisite, including supervised update and rollback.                                 |
| 3. Submission storage              | None           | Additive schema and store. Review on the integration branch until it has live callers.              |
| 4. Runtime ownership               | 2              | Independent prerequisite. Land its migration before the integration branch and regenerate together. |
| 5. Admission and queue projections | 3              | Session change. Keep the existing public path until cutover.                                        |
| 6. Provider boundary               | 3              | Can proceed alongside 5.                                                                            |
| 7. Mixed calls and steering        | 5, 6           | Same dispatcher files as 6.                                                                         |
| 8. Decisions and lifecycle         | 4, 7           | Server operations used by 9 and 11.                                                                 |
| 9. Client and wire contract        | 5, 8           | Develop fixtures and UI alongside 6–8.                                                              |
| 10. First messages                 | 5              | Independent of provider and UI work.                                                                |
| 11. Reconciliation                 | 2, 4, 7, 8, 10 | Includes startup, update and restore.                                                               |
| 12. Cutover                        | All above      | Single activation and end-to-end proof.                                                             |

Keep changes requiring a new reader together on a short-lived integration
branch. Review 5–11 as dependent changes against that branch where separate
releases would expose half a protocol. Keep incomplete paths out of released
builds. Exercise the new composition through integration tests before switching
live producers and consumers together in 12. Do not dual-write to two queues.
Merging and publishing are separate. Before rollout, verify that the running
server enforces the drain guard or follow the
[manual drain procedure](../../../CONTRIBUTING.md#upgrading-a-server-with-in-memory-prompt-queues).

## File and interface map

All paths in tasks use these repository-relative roots. `B` is `src/backend/`,
`S` is `src/backend/services/session/service/`, `R` is
`src/backend/services/session/resources/`, `W` is
`src/backend/services/workspace/`, `O` is
`src/backend/orchestration/workspace-lifecycle/`, `C` is
`src/client/features/chat/` and `H` is `S/chat/chat-message-handlers/handlers/`.
Tests named beside a file live in that directory. Each task names the files to
create or change.

- The session resource owns record mutations. Pass Prisma transaction clients to
  participating owners through an orchestration boundary. Reuse the repository's
  ownership checks and service exports.
- The adapter observes one real invocation. The dispatcher determines whether
  another invocation is permitted. Projections read committed rows and cannot
  claim them.
- Contract names below describe TypeScript types. `Tx` is
  `Prisma.TransactionClient`, `Key` is `{sessionId: string, messageId: string}`.
  `Revision` is a monotonic integer. Use the existing validated message,
  settings, attachment and provider identity types. Inject the clock, IDs and
  provider port in the test harness. Assertions below are test targets, with
  fixture setup local to each suite.

### Task 0 — Protect installations during the transition

**Files**

Change `B/orchestration/application-update.service.ts`,
`B/services/application-update-admission.service.ts`, `B/app-context.ts`,
`src/cli/{application-update-recovery,migration-policy}.ts`,
`B/orchestration/application-update.service.test.ts`,
`src/cli/application-update-recovery.test.ts` and `CONTRIBUTING.md`.

**Interfaces**

Consume the update service's existing admission gate. Add
`canSwitchWriter(): Promise<boolean>` to the update service dependencies. The
current build reports false for any volatile admission, queued input or
outstanding send. The new build may hand durable work only to a reader that
declares support for its schema.

- [ ] Add
      `it('refuses to replace a backend with queued work and no running process')`
      with `expect(updateReady).not.toHaveBeenCalled()` and
      `expect(queueIds).toEqual([id])`. Exercise concurrent admission, rollback
      and stale backup versions.
- [ ] Run
      `pnpm test application-update.service.test application-update-recovery.test migration-policy.test`.
      Expect the pending-work invariant to be unproven.
- [ ] Close admission using the existing supervisor contract. Recheck after the
      last in-flight admission settles. Refuse unsafe handoff and surface the
      reason. Preserve supervisor ownership of reopening admission. Document a
      verified drain for older installations and prevent managed rollback to an
      incompatible writer. Development migration overrides do not constitute a
      compatibility handshake.
- [ ] Repeat the suites and exercise a disposable old-to-new update with and
      without pending input. Verify the old version remains usable after
      refusal.
- [ ] Commit `Require safe handoff before replacing the prompt writer`.

### Task 1 — Count actual provider effects

**Files**

Extend `B/testing/fixtures/fake-codex-app-server.test.ts`,
`e2e/sandbox/sandbox.ts` and `e2e/sandbox/crash-points.spec.ts`.

**Interfaces**

Use the existing fake Codex rollout returned by `rolloutHolding`. Add
`turnStarts(file: string): readonly string[]` alongside it. Read every
`event_msg` with type `task_started` in order, including duplicates. The fake
already appends a turn ID containing its process nonce.

- [ ] Add `it('counts two identical inputs across a fake provider restart')`
      with `expect(turnStarts(rollout.file)).toHaveLength(2)` and
      `expect(new Set(turnStarts(rollout.file)).size).toBe(2)`. Assert that
      thread reload adds no call. Exercise the reader in the sandbox test and
      the raw event count in the fixture test.
- [ ] Run `pnpm test fake-codex-app-server.test.ts` and
      `pnpm test:e2e:sandbox crash-points.spec.ts`. Verify the fixture contract
      and the missing sandbox reader.
- [ ] Read complete JSONL records from the same file across restart. Return IDs
      only. Add a count assertion to the successful reconnect scenario for the
      follow-up sent after restart. Use this only as an independent test oracle,
      never as production evidence. Leave the expected failure isolated to the
      known lost prompt.
- [ ] Repeat the unit command and run
      `pnpm test:e2e:sandbox crash-points.spec.ts`. Only the existing expected
      failure is allowed.
- [ ] Commit `Measure provider calls independently of transcript replay`.

### Task 2 — Establish one backend owner

**Files**

Create `B/lib/data-directory-lock.ts` and
`B/lib/data-directory-lock.integration.test.ts`. Adapt
`src/cli/{index,proxy,tailscale,supervised-serve-session,application-update-recovery}.ts`,
`B/index.ts`, `factory-factory.json`, `scripts/dev-sandbox.mjs` and
`CONTRIBUTING.md`. Apply the full
[task 3.1 checklist](2026-11-27-architecture-consolidation.md#task-31-one-backend-per-data-directory-after-d5-needs-a-step-plan)
here.

**Interfaces**

Consume canonical database and worktree paths. Return
`acquireDataOwner(databasePath: string, worktreeRoot: string): Promise<DataOwner>`
with unique acquisition ID, predecessor ID if proven, a child handoff,
`assertCurrent(): void` and `release(): Promise<void>`.

- [ ] Add
      `it('rejects a second writer before migration even through a symlink')`
      with `expect(second.exitCode).not.toBe(0)`,
      `expect(migrations).toHaveLength(1)` and
      `expect(first.isAlive()).toBe(true)`. Exercise shared roots, dead process
      takeover, inherited child, predecessor rollback and stale release.
- [ ] Run
      `pnpm test data-directory-lock.integration.test supervised-serve-session.test application-update-recovery.test`.
      Expect the conflicting startup to reach migration today.
- [ ] Acquire before migrations at the outermost entry point. Serialize
      competing acquisitions for both canonical paths. Revalidate owner identity
      on takeover and release. The parent hands authority to only one backend at
      a time. Direct entry points and old launchers without a handoff must
      acquire ownership too. Route development to an isolated sandbox.
- [ ] Repeat the tests and run
      `pnpm test scripts/dev-sandbox.test.ts src/cli/serve-session.test.ts`.
      Verify the documented update and rollback exercise against a disposable
      installation.
- [ ] Commit `Fence backend ownership before database migration`.

### Task 3 — Persist submissions and their identities

**Files**

Change `prisma/schema.prisma`. Under `prisma/migrations/`, create the migration
named `20261217180000_durable_human_prompts` with its `migration.sql`. Create
`R/human-prompt.accessor.ts` and `R/human-prompt.accessor.integration.test.ts`.
Update `scripts/check-single-writer.mjs` and
`B/services/check-single-writer.test.ts`. Regenerate Prisma output.

**Interfaces**

`Submission` carries Key, original normalized text, ordered inline attachments,
voice, submitted settings, bound provider/account identity and admission
generation. Produce
`admit(tx: Tx, input: Submission): Promise<'inserted' | 'duplicate' | 'conflict' | 'full' | 'stale'>`
and `readSubmission(tx: Tx, key: Key): Promise<SubmissionView | null>`. The view
exposes key, original order, revision, current desired settings and committed
disposition.

- [ ] Add `it('deduplicates before capacity and detects changed payloads')`. At
      100 waiting messages assert `expect(retry).toBe('duplicate')`,
      `expect(changed).toBe('conflict')` and `expect(next).toBe('full')`.
      Reverse attachments, flip voice, change settings and reuse the text under
      a fresh ID with capacity. Reopen the database and compare original bytes.
      Verify unauthorized writes fail the existing ownership checker.
- [ ] Run
      `pnpm test human-prompt.accessor.integration.test check-single-writer.test`.
      Expect the new store to be absent.
- [ ] Store immutable `HumanSubmission` with unique session/message key and
      acceptance sequence, canonical fingerprint, submitted payload, desired
      settings/revision, scheduling position, optional retry time, replacement
      link, disposition and current attempt reference. Store the admission
      generation, projection revision, stop state and revocation holds on the
      session. Initialize generations for existing sessions. Keep payload bytes
      in SQLite with the row. Hash stable normalized input excluding server
      timestamps and later edits.
- [ ] Add `PromptAttempt` with session-scoped ID, ordered members and revisions,
      mode, effective settings, content digest, provider binding, runtime
      identity, generation, evidence, outcome, decision and revision. Use a
      session-scoped foreign key for the active attempt. Index queue and
      unresolved lookups by session. Retain terminal identity even after
      releasing unneeded payloads. Do not manufacture rows from old transcripts.
      Keep a single-writer test for both new tables covering direct and
      transactional writes, with an actual unauthorized accessor as a negative
      control.
- [ ] Run `pnpm db:generate`, the focused tests and `pnpm check:migrations`.
      Verify migration on a populated disposable database and a fresh one.
- [ ] Commit `Store immutable human submissions and provider attempts`.

### Task 4 — Prove runtime ownership before replacement

**Files**

Change `S/acp/{acp-client-factory,acp-runtime-spawn,acp-owned-group}.ts`,
`R/agent-session.accessor.ts`, `B/lib/owned-process-group.ts`,
`B/services/settings/resources/backup-snapshot.ts`,
`S/acp/acp-owned-group.integration.test.ts` and
`e2e/sandbox/restart-in-flight.spec.ts`. Add the ownership columns to
`prisma/schema.prisma` and create `migration.sql` in a new migration named
`20261217175000_agent_runtime_owner` under `prisma/migrations/`. Regenerate and
commit `prisma/generated/` in both schema tasks. Follow
[task 3.3](2026-11-27-architecture-consolidation.md#task-33-agent-processes-are-owned).

**Interfaces**

Consume `DataOwner`. Expose
`ensureExclusiveRuntime(sessionId: string, owner: DataOwner): Promise<'available' | 'busy' | 'unverified'>`.
Only available authorizes a replacement start.

- [ ] Add `it('does not signal a reused PID or start over an unverified owner')`
      with `expect(signals).toEqual([])` and `expect(starts).toBe(0)`. Exercise
      proven predecessor death, a still-live group, incomplete spawn
      registration and unsupported platforms.
- [ ] Run
      `pnpm test acp-owned-group.integration.test inert-runtime-backup.integration.test`.
      Expect missing ownership evidence.
- [ ] Reserve startup before spawning. Register group ID, start time and
      acquisition ID before allowing prompts. Use existing process-group
      verification. Only clean up a group whose identity and lineage match.
      Require confirmed exit before replacement. Persist an actionable block
      when evidence is insufficient. Export no live authority in logical
      backups. Release only the matching incarnation on exit.
- [ ] Run `pnpm db:generate`, repeat the tests, then run
      `pnpm test:e2e:sandbox restart-in-flight.spec.ts`. Require verified old
      adapter exit or a visible block, with no second sender. Strip runtime
      metadata from exported copies and verify the real server's record remains
      intact.
- [ ] Commit `Verify agent process ownership before replacing a runtime`.

### Task 5 — Make admission the sole publication boundary

**Files**

Create `S/store/human-submission.service.ts`. Change
`O/workspace-follow-up.orchestrator.ts`,
`W/service/lifecycle/workspace-pr-snapshot.service.ts`,
`W/resources/workspace-pr.accessor.ts`, `H/queue-message.handler.ts`,
`S/store/{session-domain.service,session-queue,session-submission,session-replay-builder}.ts`,
`S/store/session-publisher.ts`, `B/lib/chat-image-store.ts` and
`B/app-context.ts`. Extend `H/queue-message.admission.test.ts`,
`S/store/session-replay-builder.test.ts` and
`O/workspace-follow-up.orchestrator.test.ts`.

**Interfaces**

Consume task 3. Expose `submit(input: Submission): Promise<AdmissionResult>`
returning the committed view or a rejection reason, and
`projectQueue(sessionId: string): Promise<readonly SubmissionView[]>`. Workspace
follow-up accepts the same `Tx` and returns a post-commit publication callback.

- [ ] Add `it('publishes no acceptance while follow-up can roll back')`. Hold
      the workspace write. Assert
      `expect(visibleIdsAfterEachEvent).not.toContain(id)` on collected IDs
      across deltas, duplicate replies, snapshots and replay. Reject the write
      and verify both records unchanged. Separately fail publication after
      commit and verify one durable entry on reload.
- [ ] Run
      `pnpm test queue-message.admission session-replay-builder workspace-follow-up.orchestrator`.
      Expect premature queue visibility.
- [ ] Remove pre-commit insertion from the visible queue. In one transaction
      authorize, deduplicate, admit and dismiss completed PRs for a new human
      follow-up. A duplicate never repeats the side effect. Publish after
      commit, rebuilding image references from stored bytes. Include a monotonic
      projection revision to discard stale asynchronous loads. Keep claimed
      members distinct from cancellable queued members.
- [ ] Repeat the tests, including a second connection and an evicted session
      store. Verify no blink from pending to missing.
- [ ] Commit `Publish human queue state only after durable admission`.

### Task 6 — Record a send at the provider boundary

**Files**

Create `S/dispatch/human-attempt.ts`. Change `R/human-prompt.accessor.ts`,
`S/dispatch/{session-dispatch.service,session-dispatch-batch,session-dispatch-claim}.ts`,
`S/prompt/session.service.ts`,
`S/acp/{acp-runtime-manager,acp-prompt-controller}.ts`. Extend
`S/acp/acp-prompt-controller.test.ts`,
`S/dispatch/session-dispatch.service.test.ts` and task 3's integration suite.

**Interfaces**

Consume task 3 views. Define `PreparedCall` with session, current dispatch
generation, mode, ordered typed members and revisions, effective settings,
immutable content digest and provider/runtime identity. Expose
`arm(tx: Tx, call: PreparedCall): Promise<string | null>` returning the attempt
ID or a lost claim, and
`observe(attemptId: string, evidence: DeliveryEvidence): Promise<void>`.
Evidence binds the call identity to proven non-invocation, confirmed receipt,
definite terminal result or ambiguity.

- [ ] Add `it('claims a complete batch once at the last send boundary')`. Race
      two dispatchers, then cancel one member during attachment preparation.
      Assert `expect(sentIds).toEqual([[survivor]])` and
      `expect(attemptCount).toBe(1)`. Crash after arm and fail the outcome write
      in separate cases. Both yield `expect(automaticRetries).toBe(0)`.
- [ ] Run
      `pnpm test human-prompt.accessor.integration acp-prompt-controller session-dispatch.service`.
      Expect missing durable claims.
- [ ] Prepare while still cancellable. After final validation, conditionally
      claim the whole ordered set and record the attempt through
      `AcpPromptObservation.beforeSend`. On any revision mismatch roll back the
      entire claim and select again. Assert current ownership after the await
      immediately before the RPC. Record terminal evidence and settle all
      members together. Keep failed and cancelled turn outcomes separate from
      proof of receipt.
- [ ] Preserve timeout escalation independently of observation. Only release to
      the original position on typed proof of non-delivery. Persist retry
      deadlines and actionable permanent errors. Never truncate an accepted
      member if returning an unsent batch would overflow the queue. Reserve its
      capacity until conclusive receipt or settlement. Remove retry by “busy”
      text after a possible send. Accept late evidence only for the matching
      attempt and binding.
- [ ] Repeat the suites plus
      `pnpm test session-dispatch.generation-race session-dispatch-retry session-dispatch.event-fence`.
      Test an observed timeout and a stale completion against a newer
      generation.
- [ ] Commit `Bind human delivery evidence to the actual provider call`.

### Task 7 — Make mixed batches and steering safe

**Files**

Change
`S/dispatch/{session-dispatch-batch,session-mail-signal-dispatch,session-queued-steering}.ts`,
`S/delivery/{session-background-delivery.service,session-notification-delivery.service,session-pr-receipt}.ts`,
`O/workspace-notification-delivery.orchestrator.ts`,
`W/resources/{workspace-pr-delivery,workspace-notification}.accessor.ts` and
`S/acp/acp-steering.ts`. Extend the existing dispatch, steering and mail suites.

**Interfaces**

Consume tasks 5–6. Each contributing source exposes
`bindAttempt(tx: Tx, sourceId: string, revision: Revision, attemptId: string): Promise<boolean>`
and `applyDisposition(attemptId: string): Promise<void>` through its owner.
Index original source identities in the attempt membership so a pending
acknowledgement cannot reselect them.

- [ ] Add `it('keeps a mixed receipt after the PR acknowledgement fails')` with
      `expect(providerCalls).toHaveLength(1)` and
      `expect(replayedMemberIds).toEqual([])`. Add
      `it('serializes steer, cancel and ordinary dispatch for one ID')` with
      `expect(successfulClaims).toBe(1)`.
- [ ] Run
      `pnpm test session-queued-steering session-mail-signal-dispatch session-dispatch.service session-notification-delivery.mail`.
      Expect the human steer to lack a durable attempt.
- [ ] Bind all prepared owners in the same pre-call transaction. A lost claim
      invalidates the entire selection. Allow preparation to omit blocked PR
      work. Reconcile individual source acknowledgements idempotently after
      settlement. A partial PR marker cannot prove receipt of all human inputs.
      Preserve source-only resolution policies.
- [ ] Arm steering separately against the active turn. Wait for the claim to
      commit before the RPC. `injected` consumes the member, `promptRequired`
      releases it in place, and an ambiguous response holds subsequent sends. Do
      not interrupt the original turn to manufacture evidence. Reuse late-result
      hooks. Guard PR sends and mail wakes against human holds.
- [ ] Repeat the tests plus
      `pnpm test workspace-pr-delivery-batch session-pr-receipt workspace-notification-delivery.orchestrator`.
      Verify a lost mixed receipt and a steering timeout cannot wake the same
      session through another owner.
- [ ] Commit `Bind steering and mixed delivery to one recorded call per effect`.

### Task 8 — Resolve human holds and enforce lifecycle decisions

**Files**

Create `S/store/human-prompt-decisions.ts` and
`R/human-prompt-decisions.integration.test.ts`. Modify
`R/human-prompt.accessor.ts`, `H/{remove-queued-message,stop}.handler.ts`,
`S/config/session-queued-settings.ts`,
`S/lifecycle/session-termination.coordinator.ts`,
`O/workspace-archive.orchestrator.ts`,
`W/resources/workspace-delete.accessor.ts`, `S/data/session-data.service.ts` and
`B/trpc/session.trpc.ts`.

**Interfaces**

Consume tasks 4–7. Expose
`cancel(key: Key, revision: Revision): Promise<'cancelled' | 'already_started' | 'stale'>`,
`resolveAttempt(id: string, revision: Revision, action: 'continue' | 'resend'): Promise<'resolved' | 'stale' | 'full' | 'blocked'>`
and
`revoke(tx: Tx, sessionId: string, reason: 'stop' | 'archive' | 'delete' | 'authority'): Promise<void>`.
Authorize every operation for the bound session. A stale response requests a
fresh view.

- [ ] Add
      `it('holds the waiting tail until all human uncertainty is resolved')`.
      With an unknown turn, an unknown steer and 100 waiting entries assert
      `expect(steerFirst).toBe('blocked')`, `expect(resend).toBe('full')`,
      `expect(revisionAfter).toBe(revisionBefore)`. Free space and race two
      decisions. Expect exactly one replacement group.
- [ ] Run
      `pnpm test human-prompt-decisions.integration remove-queued-message.handler session-termination.coordinator session-queued-settings`.
      Expect no durable decision path.
- [ ] Persist settings changes by field and revision, separately from original
      content. Compare revisions for cancellation and settings edits. Reconcile
      proof first. Otherwise require prior runtime quiescence and resolve the
      oldest hold. Continue records a decision without inventing delivery.
      Resend creates fresh linked human IDs at the original scheduling position
      in one isolated group. A steering resend becomes its own turn. Preserve
      the unknown original. Suppress replay of original external members through
      task 7.
- [ ] On user stop, rotate admission generation, block admission while stopping
      and record cancellation of waiting work before success. Preserve armed
      attempts. On write failure still stop the runtime, block locally and
      report failure. Eviction, shutdown and ordinary crashes preserve queued
      work. Archive and revocation retain an explicit hold until authorized
      again. Delete fences dispatch before erasing content. Keep terminal
      identities until the corresponding history is deleted. Exercise
      `expect(staleSubmit).toBe('stale')` after stop and verify an identical
      retry of a cancelled submission returns its durable outcome.
- [ ] Repeat the tests plus
      `pnpm test workspace-archive.orchestrator session.router.test`. Exercise
      stale frames, late receipts, edit versus claim, same-ID replay after
      cancellation and withdrawal during a live call.
- [ ] Commit
      `Persist session decisions without treating teardown as cancellation`.

### Task 9 — Make the browser handoff recoverable

**Files**

Modify `src/shared/websocket/chat-message.schema.ts`,
`src/shared/acp-protocol/protocol/chat-server-message-schema.ts`,
`B/routers/websocket/{chat.handler,chat-message-router}.ts`,
`src/lib/chat-protocol.ts`,
`C/{use-chat-actions,use-chat-transport,use-chat-state,use-chat-persistence,use-chat-websocket}.ts`,
`C/chat-input/hooks/use-chat-input-actions.ts`,
`C/reducer/slices/messages/{session-state-delta,snapshot}.ts` and
`C/transcript-rows.tsx`. Create `C/pending-submissions.ts` and
`C/pending-submissions.test.ts`. Use the existing per-send drop option in
`src/hooks/use-websocket-transport.ts`.

**Interfaces**

Consume tasks 5 and 8. Add capability `durable-human-prompts-v1` to chat session
negotiation. Require the server-issued admission generation on new sends. Expose
`lookupSubmission(key: Key): Promise<SubmissionView | null>` on authenticated
session reads and the task 8 decision mutations. Include outstanding human
attempts, their revisions and hold reasons in initial and incremental views.

- [ ] Add
      `it('keeps a newer draft when image loading or an old acknowledgement finishes')`
      with `expect(composer.value).toBe('second draft')`. Add
      `it('looks up pending IDs before any reconnect send')` with
      `expect(sentQueueFrames).toHaveLength(0)` for both a committed ID and a
      missing ID. Preserve attachment order and voice through reload.
- [ ] Run
      `pnpm test pending-submissions use-chat-input-actions use-chat-transport pending-sends chat-message.schema`.
      Expect premature clearing or blind replay.
- [ ] Freeze ID, session, draft revision and options before image
      materialization. Keep the original composer intact on failure. Persist
      pending bytes keyed by session and ID in browser storage before clearing
      just that revision. If local persistence fails, keep the draft. Use
      origin-local IndexedDB records scoped to the current installation, user
      and session. Discard local copies on sign-out. Remove them on committed
      acknowledgement, confirmed discard or deletion, retaining pending work
      across reloads. Remove the second clear path. Drop transport buffering for
      submission and decision frames. On reconnect query by ID, clear only
      committed entries and offer explicit review of missing ones. Recheck the
      original ID in the replacement transaction and reserve the missing
      original key as superseded if replacing it. Reject late original frames.
      Enforce the current binding and generation for new sends, including
      explicit replacements.
- [ ] Render **Delivery unknown**, **Continue without resending** and **Send
      again** with a duplicate-effect warning. Show held work and retain cancel
      actions. Send the expected attempt revision. Refetch after stale results.
      Reject untrusted frames attempting to reuse a server-reserved initial ID.
      Retire direct unkeyed `user_input` delivery at cutover. Reject
      incompatible writers before effects with an actionable upgrade message.
      Keep old capabilities active until both ends switch.
- [ ] Repeat the tests plus
      `pnpm test chat-direct-input-recovery chat-message-router use-websocket-transport.replay transcript-rows.recovery chat-server-message-schema`.
      Convert legacy success fixtures to explicit upgrade rejection and check
      two tabs resolving the same hold.
- [ ] Commit
      `Reconcile pending chat submissions by ID and surface uncertain delivery`.

### Task 10 — Give the first instruction a stable identity

**Files**

Change `B/trpc/session.trpc.ts`,
`S/data/{session-data.service,session.repository}.ts`,
`W/service/lifecycle/creation.service.ts`, `W/resources/workspace.accessor.ts`,
`R/agent-session.accessor.ts`,
`O/{workspace-init-initial-message,workspace-init.orchestrator}.ts`,
`S/chat/session-load.service.ts` and `S/store/session-domain.service.ts`. Extend
`O/workspace-init-saved-prompt.test.ts`, `B/trpc/session.router.test.ts` and
`S/chat/session-load.service.test.ts`.

**Interfaces**

Consume task 5 through a transaction-aware
`admitInitial(tx: Tx, input: Submission): Promise<SubmissionView>`. Reserve a
server-only initial identity from workspace creation ID or new session ID.
Persist a typed initial instruction in the existing creation metadata until
bound. Retain its small identity, target and disposition after removing
redundant payloads.

- [ ] Add
      `it('retries setup after a changed issue without creating a second prompt')`
      with `expect(admissions).toHaveLength(1)` and
      `expect(admissions[0].text).toBe(originalText)`. Include cancelled,
      delivered, replaced-session and legacy cases. Fail admission and assert
      `expect(ready).toBe(false)`.
- [ ] Run
      `pnpm test workspace-init-saved-prompt session.router.test session-load.service creation.service.test`.
      Expect a new ID or missing durable input.
- [ ] Persist the initial instruction and images with the workspace creation
      request. Resolve issue inputs once. Atomically bind the reserved identity
      and admit before READY. On retry consult that identity before rebuilding
      content. Session creation with initial text commits both records or
      neither. Exclude event-owned launches. Legacy inputs without reliable
      evidence remain available for review without dispatch.
- [ ] At cutover remove random initial IDs, the publication map, initial-text
      storage in memory, browser-load consumption and their bridges. Retain the
      initial disposition across session deletion until workspace deletion.
      Replace duplicate enqueue tests with evidence that loading twice cannot
      authorize delivery.
- [ ] Repeat the suites plus
      `pnpm test workspace-init-startup-order workspace-init.orchestrator session-creation.composition`.
- [ ] Commit `Admit initial human instructions once with their creation owner`.

### Task 11 — Reconcile eligible work and make restores inert

**Files**

Create `S/dispatch/submission-reconciler.ts` and
`S/dispatch/submission-reconciler.integration.test.ts`. Modify
`R/human-prompt.accessor.ts`,
`S/dispatch/{session-dispatch.service,session-dispatch-retry}.ts`,
`B/{app-context,server,application-shutdown}.ts`,
`B/orchestration/data-backup/data-backup.service.ts`,
`B/services/settings/resources/{backup-snapshot,data-backup.accessor}.ts`,
`src/cli/backup.ts` and
`B/orchestration/data-backup/inert-runtime-backup.integration.test.ts`.

**Interfaces**

Consume tasks 2, 4, 7, 8 and 10. Expose `wake(sessionId: string): void`,
`scanDue(signal: AbortSignal): Promise<void>` and
`markRestored(tx: Tx): Promise<void>`. Reuse `JobRunner` and
`tryDispatchNextMessage`. Check ownership again on the final claim.

- [ ] Add
      `it('makes progress beyond a blocked page without a browser or a wake')`.
      With 101 blocked sessions, one stuck call and an eligible tail, assert
      `expect(startsForTail).toBe(1)`, `expect(duplicateStarts).toBe(0)`. Test
      simultaneous scans, repeated wakeups and shutdown during preparation.
- [ ] Run
      `pnpm test submission-reconciler.integration inert-runtime-backup.integration src/cli/backup.test.ts`.
      Expect an unseen session to remain idle.
- [ ] Scan on startup and every 30 seconds in pages of 100 sessions, rotating a
      stable cursor. A short scan schedules bounded per-session work and yields
      without waiting for full provider turns. Coalesce wakes, observe shutdown
      and avoid an unbounded in-memory queue. Trigger the same path on
      admission, authorization changes, settlement, turn completion, settings
      updates and due retries. Rebuild eligible projections from durable records
      without loading a browser transcript.
- [ ] On restore rotate generations, strip process authority, preserve evidence
      and hold stale work for explicit review before any scan. Generate a fresh
      value on each restore, including two restores of the same backup. Apply
      this to logical imports and stamp the CLI SQLite backup copy as awaiting
      restore initialization before publication. In `B/index.ts` consume this
      marker transactionally under the new owner before enabling any writer.
      Leave the live database untouched. Preserve these holds in subsequent
      backups. For legacy backups without the new schema, never reconstruct
      sends from historical text. Document raw database replacement outside the
      supported restore path.
- [ ] Repeat tests plus
      `pnpm test job-runner server.shutdown session-dispatch-retry backup-import.integration`.
      Compare normal operation, plain restart and restoration of a backup taken
      before a successful send. Only the restore requires explicit
      reauthorization of otherwise eligible work.
- [ ] Commit
      `Reconcile unseen sessions without granting restored work authority`.

### Task 12 — Switch writers and prove the promise

**Files**

Change `B/{app-context,server}.ts`,
`B/orchestration/application-update.service.ts`,
`B/services/application-update-admission.service.ts`,
`src/cli/{application-update-recovery,migration-policy}.ts`,
`B/routers/websocket/chat-message-router.ts`, `H/user-input.handler.ts`,
`S/store/session-submission.ts`, `S/acp/acp-prompt-controller.ts`,
`e2e/sandbox/{crash-points,restart-in-flight}.spec.ts` and the affected
compatibility tests. Retire superseded helpers in tasks 5, 9 and 10 when
switching their callers. Record the supported upgrade path in `CONTRIBUTING.md`.

**Interfaces**

Compose tasks 0–11. Use the update gate from 0 after admission closes. Verify
the incoming reader understands the durable schema and chat capability before
enabling it. Test both directions of version skew.

- [ ] Add `test('advances a queued prompt with no browser after SIGKILL')` using
      the existing `after-message-queued` point. Close the tab, restart and
      assert
      `await expect.poll(() => turnStarts(rollout.file).length).toBe(before + 1)`
      before reopening. Reconnect and trigger another reconciliation, then
      assert the count is unchanged. Reproduce #3358 by holding the previous
      turn, queueing B and killing the backend. An unresolved A must keep B held
      across another restart. Resolve A and observe exactly one B.
- [ ] Run
      `pnpm test:e2e:sandbox crash-points.spec.ts restart-in-flight.spec.ts`.
      Verify failure on the old composition. Preserve the original successful
      reconnect checks. Add `crashAt('after-human-attempt-armed')` after arm and
      `crashAt('before-human-attempt-settlement')` after the provider returns,
      restricted to the human observation path. Test each with the sandbox-only
      crash mechanism. Neither ambiguous case permits an automatic replay.
- [ ] Test the release candidate against the guarded writer and a manually
      drained 0.5.18 installation. Add
      `it('rejects legacy input before any effect')` with
      `expect(providerCalls).toHaveLength(0)` for stale client frames. Run
      `pnpm test application-update.service.test chat-direct-input-recovery`
      before and after cutover.
- [ ] Switch live readers and writers together. Remove obsolete browser-load
      dispatch, unkeyed send handling, process-only deduplication, transient
      human queue clearing, and retry-by-string. Audit every remaining provider
      entry point against the session hold, including direct automation sends on
      a shared session. Keep a pre-effect rejection for legacy frames. Drop
      orphaned test fixtures and obsolete exceptions only after replacement
      cases pass.
- [ ] Remove the one relevant `test.fail()` after green provider-count evidence.
      Run `pnpm test --coverage`, `pnpm check:coverage:critical`,
      `pnpm test:storybook`, `pnpm test:e2e:sandbox` and `pnpm check`. Require
      zero unexpected failures and no new skips. Retest upgrade, supported
      backup restore and rejected downgrade with disposable data.
- [ ] Commit
      `Activate durable human delivery and retire the volatile queue path`.

## Release review

Compare the tested tree with the candidate release and check the PR queue for
unresolved feedback. In the release notes call out the new uncertainty actions,
restore holds and the legacy drain requirement. If ownership or provider
evidence cannot be verified, leave dispatch blocked and preserve the records.
Never roll back by deleting the new tables. The acceptance criterion is that
every accepted instruction remains accounted for, even when another send might
duplicate an external effect.
