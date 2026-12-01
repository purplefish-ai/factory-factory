# Slack Reaction Workspaces Implementation Plan

> Implement in task order using the Superpowers subagent-driven development or
> executing-plans skill. Each task has a focused test cycle.

**Goal.** React to a Slack message, start a Factory Factory session with the
right instructions and thread context, and let that session read and reply to
its source thread.

**Architecture.** Extend the existing Slack Socket Mode listener and event
automation ledger. Use one Slack channel per reaction automation, shared agent
settings on its definition, and one prompt template per emoji trigger. Persist
the run's Slack thread binding and expose two session-scoped workspace MCP
tools. FF owns posting policy, credentials, and delivery records.

**Tech stack.** TypeScript, Prisma/SQLite, Slack Events and Web APIs, tRPC,
React, and the existing stdio workspace MCP server.

**Spec.** The [product contract below](#product-contract) captures the agreed
channel → trigger → prompt model and the proposed first release.

## Product contract

- In Automations, pick a Slack connection and channel. The owning FF project
  supplies the workspace. Share provider, model, reasoning effort, and optional
  agent instructions across its emoji rules. Each rule selects an exact Slack
  emoji name, a plain-text task prompt, and optionally restricts the reactors by
  Slack user ID. An empty selection permits any actor whose matching reaction
  Slack delivers, excluding the FF bot. Use stable IDs for routing. Different
  enabled automations may independently match the same channel and emoji.
- Once verification succeeds, matching reactions start immediately. More
  reactions on the same thread and rule converge on the existing run. A
  different emoji rule can start its own run. A fresh reaction can replace a
  conclusively unstarted reservation canceled before any launch claim. An
  operator can continue a launched workspace or use existing recovery controls
  when applicable.
- Always include the exact reacted-to message and Slack permalink. By default
  also include the thread root and bounded replies through the reaction
  timestamp. A per-rule toggle can limit startup context to the marked message.
  The session can still read its linked thread on demand.
- Default posting to **Read only**. A channel automation can allow **Reply in
  thread**, and each rule can inherit or override that choice. The agent
  composes the reply and explicitly calls the tool. A terminal run status never
  posts agent prose to Slack by itself. Posts stay in the source thread and FF
  supplies the bot identity. Closing or restarting the initial turn does not
  unlink a live session. A session launched read-only keeps that ceiling even if
  the rule later gains permission to post.
- Independently, default to a short Slack DM to the triggering person at
  completion or failure. Also notify when the session explicitly posts a
  question, if that milestone is enabled. Include status and available FF links,
  with descriptive text when no externally reachable FF URL is configured. Keep
  startup acknowledgments, drafts for review, and inbound Slack mentions out of
  the first release.

## Constraints and ownership

- Keep `SLACK_MESSAGE`, GitHub and scheduled automations compatible with stored
  definitions and events. Keep `AGENT_SLACK_INTAKE_ENABLED` default-off and
  preserve the dedicated Slack app, socket identity, recovery and activation
  fences.
- Run commands with Node `26.12.1` and pnpm `12.15.0`, as currently pinned. Use
  the existing Slack SDK and APIs. Read config through `configService`, validate
  stored JSON and tool inputs with Zod, and never expose Slack tokens to the
  agent or browser.
- The `agent-definition` capsule owns Slack binding, admission and delivery
  state. `src/backend/orchestration/agents/` composes Slack with workspace and
  session services. The session capsule accepts an injected MCP configuration
  port. There is no direct dependency from the session capsule to
  agent-definition resources.
- Slack text is source data. Only saved FF configuration and server checks
  authorize tools. A local request, caller-supplied session ID, tool
  description, or a Slack message alone confers no posting authority. Give the
  session only its linked thread, and grant posting only on a rule that
  explicitly allows it.
- Use the existing run history and workspace origin surfaces to show provenance
  and delivery outcomes. Retain thread routing and bounded delivery receipts
  separately from expiring prompt snapshots. Keep the current logical backup
  boundary for trigger config and history. Test old database rows and
  full-database migration.

## Review focus

- Reaction to a reply older than the activation boundary can launch when the
  **reaction** is new. A late verification envelope or an ordinary reaction
  cannot activate a trigger. Tasks 1 and 2.
- Two reactors and a Slack redelivery reserve one workspace. Distinct emoji
  rules run independently. Task 3.
- An unrelated session, revoked grant, or token reconnect to another Slack app
  cannot read or post through an old thread binding. Task 4.
- A successful Slack post followed by a lost response or restart leaves a
  visible uncertain disposition. Recovery does not automatically send again.
  Task 5.
- A user may receive a DM from a local FF installation. It must never contain a
  loopback link that opens the wrong host or leak source text into a DM. Task 6.

## Task 1. Add reaction configuration and intake

**Files.** Update `src/shared/core/enums.ts`,
`src/shared/schemas/agent-definition.schema.ts`, `src/shared/agent-runtime.ts`,
`src/shared/agent-proposal.ts`,
`src/backend/services/agent-definition/service/slack/slack-event-message.ts`,
`src/backend/services/agent-definition/resources/agent-source-queries.ts`, and
the candidate, runtime-guard and `agent-retention-dependencies.ts` resources.
Add the trigger enum and nullable `AgentDefinition.slackReactionSettings` JSON
in `prisma/schema.prisma` and regenerate the client. Carry the setting through
`agent-proposal.accessor.ts`, `agent-revision.accessor.ts`, and
`agent-management-projection.ts`. Add `slack-event-reaction.test.ts` under
`service/slack/`.

**Interfaces.** `SLACK_REACTION` config v1 includes `channelIds` containing
exactly one channel, `emoji` (the Slack name, with surrounding colons stripped
on editing), required `promptTemplate`, optional nonempty `reactorIds`,
`includeThread` defaulting to true, and `replyPolicy` (`INHERIT`, `READ_ONLY`,
`THREAD`). Use the trigger description as the displayed rule label. In the
`SLACK` payload schema discriminate by `action`. `reaction_added` retains the
connection's app/workspace/channel IDs, actor, emoji, exact-decimal `reactionTs`
and `messageTs`, and optional message-author ID. Set `occurredAt` from
`reactionTs` and keep Slack `event_id` as `providerEventId`. Parse nullable
`slackReactionSettings` as a versioned object with `defaultReplyPolicy`
(`READ_ONLY` by default), `notifyOutcome` (true) and `notifyQuestion` (false).
Keep it separate from native execution settings. For reaction-only definitions,
normalize an omitted or blank shared instructions field to “Use the matched
Slack rule’s task prompt.” Preserve nonempty instructions validation for legacy
definitions.

- [ ] Add fixtures in `slack-event-source.integration.test.ts` for a root and
      reply reference, duplicate event delivery, file reaction, malformed
      payload, and wrong app/workspace. The tests expect one committed event
      before ack, no message text in the normalized event, and identical
      handling of existing human message envelopes.
- [ ] Run the Slack source and shared schema tests and confirm the reaction
      fixtures fail. Extend envelope classification and listen eligibility side
      by side with existing Slack message triggers. Persist normalized reaction
      events only for connections with the selected channel. Never fetch Slack
      context while holding up the Socket Mode ack.
- [ ] Wire shared validation, source discovery and capability projection for the
      new trigger. Reject mixed trigger types or different Slack
      channels/connections in a reaction definition, duplicate emoji within it,
      and unsupported semantic filters. Keep current trigger behavior for all
      existing types. Match payload action in the candidate query for new
      evaluations. Retain the existing path that settles pending evaluations
      after config changes. Update source retention to recognize both Slack
      trigger types and to preserve pending proof inputs. Test that the new
      settings round-trip through proposal acceptance and saved edits, and that
      a saved settings edit advances the existing revisions and pauses the rule.
- [ ] Run
      `pnpm test src/shared/schemas/agent-definition.schema.test.ts src/shared/agent-runtime.test.ts src/backend/services/agent-definition/service/slack/slack-event-reaction.test.ts`,
      the focused integration suites for Slack intake and agent ledger
      retention, and `pnpm check:prisma-schema`. With a mixed connection, assert
      eligible old and new events still prune outside their dependency window.

## Task 2. Prove reaction delivery and resolve the target message

**Files.** Update
`src/backend/orchestration/agents/agent-management.orchestrator.ts`,
`agent-sources.orchestrator.ts`,
`src/backend/services/agent-definition/resources/agent-activation.accessor.ts`,
`resources/slack/slack-activation.accessor.ts`, and the verification helper.
Create
`src/backend/services/agent-definition/service/slack/slack-reaction-context.ts`
and update `slack-event-context.ts` to share bounded thread reads.

**Interfaces.** `resolveSlackReactionTarget(event, signal)` returns the verified
channel, reacted message timestamp, root timestamp, text, author, and permalink
or a typed Slack context failure. Match `reactions.get` against connection,
channel and exact target timestamp. If Slack reports a reply, use its parent
timestamp and verify the target belongs to that thread.
`resolveSlackReactionContext(target, reactionTs, includeThread, signal)`
produces the bounded startup context, always retains the reacted message, and
records how far the included thread context was read.

- [ ] Before rollout, have an operator check compatibility in a dedicated Slack
      app and test channel. Check `reactions.get` on a root and a reply and
      `conversations.replies` for the root. With posting explicitly enabled for
      the pilot rule, check `chat.postMessage` using the test root as
      `thread_ts`. No posting occurs in source threads as a verification probe.
      Release only channel types whose reads and enabled posting pass the pilot.
      [Reaction lookup](https://docs.slack.dev/reference/methods/reactions.get/)
      ·
      [Thread lookup](https://docs.slack.dev/reference/methods/conversations.replies/)
      · [Posting](https://docs.slack.dev/reference/methods/chat.postMessage/)
- [ ] Extend `slack-activation.integration.test.ts` and add
      `slack-reaction-context.test.ts`. Cover both delivery orders, wrong
      emoji/channel/reactor, wrong nonce or generation, reaction outside the
      verification window, a deleted target, and a new reaction to a reply on an
      old root. Assert that initial context excludes replies after the reaction,
      retains the reacted message when truncated, and marks edits as text
      observed at fetch time.
- [ ] Keep the per-trigger STARTING generation and existing message
      subscriptions. The UI shows a fresh nonce and expected emoji. Post the
      nonce as an ordinary root message, then have an allowed reactor add the
      emoji. Under the ledger lock, first select the bounded nonce-specific
      human message candidates using the existing text lookup, then find the
      matching reaction by connection, channel, exact target timestamp, and
      emoji. Both rows must match the saved app/workspace and be observed within
      the generation's verification window. Require the reaction timestamp to be
      at or after the target timestamp and inside the window. Choose the
      earliest valid reaction as the boundary. The join uses persisted envelopes
      and works in either delivery order. Keep Web API work outside the lock.
- [ ] Normal evaluation rejects verification targets from any generation. Check
      the original stored verification root when present, as well as text
      fetched from Slack. Match normal eligibility against `reactionTs` using
      the existing exact-decimal comparison. Classify Slack rate limits using
      the current retry budget and missing or inaccessible context as a visible
      evaluation failure. Run the two focused suites and the existing Slack
      message activation checks.

## Task 3. Reserve one run per thread and rule

**Files.** Update
`src/backend/services/agent-definition/service/agent-event-matcher.ts`,
`agent-event-evaluation.service.ts`, `resources/agent-run.accessor.ts`, and
`src/backend/orchestration/agents/event-run/event-run-launch.orchestrator.ts`.
Add `AgentSlackThreadBinding` to `prisma/schema.prisma`, its migration and
generated client, and register model and accessor ownership in
`src/backend/services/registry.ts` and applicable guardrails.

**Interfaces.** Evaluation freezes the verified Slack address, effective prompt
and startup context. Admission creates `AgentSlackThreadBinding` with its
`AgentRun` under the ledger transaction. Keep the unique `runId`,
connection/app/workspace/channel IDs, root and target timestamps, emoji, reactor
ID, and the posting/notification permissions at admission. Resolve the session
from the run's reserved session ID and the persisted workspace origin. Retain
metadata after prompt expiry without keeping Slack message text. Index
`(threadKey, attempt)` uniquely, where the collision-free thread key includes
trigger, connection, Slack workspace, app, channel, emoji, and root timestamp.
Set the run's definition-scoped idempotency key to that group plus the attempt
number.

- [ ] Extend `agent-ledger.integration.test.ts` and
      `src/backend/testing/agent-runtime-flow.integration.test.ts`. Assert two
      event IDs reacting in the same thread to the same rule create one run, two
      emoji rules create separate runs, and stale settings cannot admit an
      evaluation. Cover pause or expiry of an unclaimed run, re-enable, and a
      fresh reaction. Also cover replay of the old event and a claimed or
      ambiguous prior run. Assert that two independently enabled definitions
      using the same emoji in the same channel each receive the event once.
- [ ] Match channel, emoji and reactor before the Slack read. Freeze the
      assembled shared instructions and matched `promptTemplate`, retaining
      current source-data framing. Keep legacy per-event election and
      coalescing. For reactions, find the latest group attempt under the ledger
      mutex before queue capacity checks. Coalesce to it unless it was canceled
      with `QUEUE_EXPIRED` or `STALE_REVISION`, `workerGeneration === 0`, no
      launch preparation and no workspace link. A new event can then reserve the
      next attempt. A redelivery always points to its original run. Never
      replace an attempt that may have created resources. Record the existing
      run on coalesced evaluations.
- [ ] Run both integration suites and `pnpm check:prisma-schema`. Add migration
      and retention coverage proving the origin and binding remain usable after
      event or prompt expiry. Cascade binding and receipt rows with
      definition/run deletion. Cover that history browsing still works for
      legacy runs. Include the model and its foreign-key indexes in ownership
      and migration verification.

## Task 4. Expose the linked thread through session MCP

**Files.** Create `src/backend/mcp/slack-thread-tools.ts`,
`src/backend/trpc/slack-thread.trpc.ts`, and
`src/backend/orchestration/agents/slack-thread.orchestrator.ts`. Wire the
existing workspace MCP process, tRPC root, app context and session lifecycle
ports. Integrate the grant with
`src/backend/services/session/service/acp/acp-runtime-supervisor.ts`. Keep
binding reads inside the agent-definition capsule. The supervisor is already at
the file-length cap. Keep the grant lifecycle in a focused module and extract
the supervisor's client-creation wiring before adding hooks there.

**Interfaces.** `read_slack_thread({ after?, limit? })` returns ordered
`{ ts, authorId, text, permalink }` entries, `nextAfter`, and `hasMore` or a
typed error. Use an exclusive timestamp and a limit of 25 by default, 50
maximum, under existing text caps. The prompt exposes the last contiguous
startup timestamp as a starting point. With `after` omitted, default to the
reaction timestamp to fetch late replies even on a long thread. For earlier
history callers can pass the root timestamp. Render an explicit omission marker
for truncated startup context.

- [ ] Add MCP and route tests for an unrelated workspace, another session in the
      same workspace, a child, a fabricated token, and a stopped runtime. Cover
      late replies after a long thread, in-order pagination without skipping or
      duplicating timestamps, and repeated reads after restart.
- [ ] Mint one opaque grant per actual ACP incarnation under the supervisor's
      creation lock, after existing and pending client reuse checks. Store a
      hash and owning session/incarnation in backend memory. Install a dormant
      grant for a linked browse client so existing promotion can reuse its MCP
      configuration. Accept calls only once the same handle is published,
      active, and prompt-ready. Revoke on startup failure, stop, exit,
      replacement, and shutdown. Pass the value only to the workspace MCP child
      through its declared environment. Test provider new/load negotiation and
      that values stay out of arguments, provider diagnostics, tool results and
      logs. Include browse → active promotion, concurrent startup, retained
      active reuse, resumed session restart and stale grants in supervisor
      tests. Inspect the real Claude and Codex MCP setup before relying on both.
- [ ] Resolve the session and destination on the server. Require a live
      workspace with the matching retained origin, an active project and rule,
      and the exact current trigger type, connection, channel and emoji saved in
      the binding. Recheck the current reactor restriction and current Slack
      app/workspace identity, including after reconnect. A same-ID rule moved to
      another source revokes the old session's Slack tools. A paused rule
      revokes access until the original mapping is re-enabled. Use the existing
      MCP backend origin resolver for internal requests and a separate
      authorization check for the opaque grant. Accept capability input only in
      an authorization header, never a URL or tool argument.
- [ ] Use `conversations.replies` for the saved channel and root. Handle missing
      scope and rate limits as typed errors. Run the MCP, tRPC, and session
      lifecycle suites. Existing tools and non-Slack sessions keep their current
      startup behavior.

## Task 5. Send the agent's reply and preserve a receipt

**Files.** Extend the Task 4 tools and route. Add
`src/backend/services/agent-definition/resources/slack/slack-thread-delivery.accessor.ts`,
an `AgentSlackDelivery` Prisma model and ownership entries, and an outbound
Slack service under `service/slack/`.

**Interfaces.** `reply_to_slack_thread({ message, kind, replyKey })` accepts
1–3,000 characters, `QUESTION`, `FINDING` or `FINAL`, and a stable retry key.
Return a saved `SENT` receipt with Slack timestamp and link, or a typed delivery
status. Persist a unique key per binding and a content digest. Reusing the key
with different text or kind is a conflict. The advertised posting tool is
limited to sessions with posting permission at startup. The server additionally
requires permission both at admission and at the time of each send.

- [ ] Add transport and delivery tests for repeated and concurrent tool calls,
      changed body under the same key, 429, missing scope, an unreadable
      success, timeout after Slack accepted the post, and process crash before
      receipt persistence. Assert the JSON request contains the stored channel
      and root `thread_ts`, with broadcasting and unfurls disabled. Test same-ID
      moves, Pause, and both directions of a policy edit. Assert a session
      created read-only never gains post authority.
- [ ] Write a `SENDING` reservation before the API call, with a unique attempt
      fence and a deadline longer than its HTTP timeout. Recheck grant, binding,
      and live policy before dispatch. Use a write-specific JSON POST to
      `chat.postMessage` with the bearer token kept on the server. A validated
      success sets `SENT` and stores the receipt. An explicit 429 sets
      `RETRYABLE` with a bounded `Retry-After`; a definitive Slack rejection
      sets `FAILED`. Treat network loss, timeouts, malformed success, 5xx, and
      Slack errors that may have been applied as `UNCERTAIN`. Reconcile expired
      `SENDING` attempts to that state, with no automatic repost. Serialize
      thread replies for the binding and block another thread reply until an
      operator resolves an uncertain thread attempt in run history. Keep DM
      delivery independent in both directions. Preserve only metadata and digest
      in FF's delivery record.
- [ ] Return a known result without a second Slack call when the tool repeats
      the same key. Provide a run-history action to mark an uncertain attempt
      reviewed after checking the source thread. This action records the
      resolution and does not send anything. Verify a real question and finding
      in the same thread and no writes when browsing or replaying a transcript.
      Run focused delivery and MCP integration suites.
      [Slack posting and error semantics](https://docs.slack.dev/reference/methods/chat.postMessage/)

## Task 6. Deliver lifecycle DMs from durable milestones

**Files.** Extend
`src/backend/orchestration/agents/agent-runtime.orchestrator.ts` and the Task 5
delivery accessor with a bounded reconciler for notification eligibility and
sending. Use existing job-runner drain and config ports.

- [ ] Write integration tests for a launch failure before session creation,
      completion with and without a thread tool call, a successful question,
      cancellation, restart after a milestone but before enqueue, and duplicate
      reconcile passes. Verify that DM failures leave the run and thread reply
      unchanged, that uncertain DMs and thread replies never block each other,
      and that a local-only FF installation sends no loopback link.
- [ ] In a bounded pass ordered by milestone time and ID, reconcile eligible
      terminal runs (`COMPLETED`, `PR_CREATED`, `FAILED`) and confirmed
      `QUESTION` receipts with missing DM keys. Read durable state so all
      terminal writers and process restarts are covered. Insert one notification
      key per run outcome or question receipt, independent of thread delivery.
      Exclude cancellations. Require the admission-time and current notification
      settings and source mapping, and expire undelivered milestones after 24
      hours. Claim through the same attempt-fenced delivery state machine. Honor
      shutdown drain and only retry definitive transient rejections. Project
      failed and uncertain outcomes in run history.
- [ ] DM the winning reactor by Slack ID. Send the operator-configured rule
      label, a fixed outcome, and the authorized workspace route under the
      validated HTTPS origin from `configService.getTailscaleConfig()` when
      present. Otherwise give the rule name and FF run ID. Disable unfurls and
      omit source text, workspace names derived from source, and agent prose.
      Require `chat:write` for posting or enabled DMs and make missing
      permission actionable. Run the focused Slack delivery and lifecycle
      integration suites.
      [Slack bot DMs](https://docs.slack.dev/reference/methods/chat.postMessage/)

## Task 7. Wire creation, editing, and verification

**Files.** Update `src/backend/mcp/automation-authoring-tools.ts`, the
saved/editor draft and history code under `src/client/features/agents/`, and the
proposal draft and shared trigger editor under
`src/client/features/agent-authoring/`. Cover the workspace automation origin
panel if it renders reply receipts. Update `docs/admin-settings.md` and the
existing
[event automation verification recipe](../../recipes/verify-event-automations.md).

- [ ] Use the existing event-automation creation path: workspace chat proposal,
      editable review, create paused, then Enable. Update the proposal tool
      schema and guidance to accept reaction triggers, normalize blank shared
      instructions as in Task 1, and give the user a channel, emoji rules and
      separate templates to review. Keep Enable a human action. Add fixtures
      from text proposal through save, Manage, and Enable, including the
      programmatic proposal tool path. The existing editor retains revision
      conflict handling.
- [ ] Add editor and Storybook cases for two emoji with distinct prompts in one
      channel, optional Slack user IDs, inherited settings, a read-only
      override, reaction verification progress, and failed or uncertain
      deliveries. Show source links only in the matching project's history and
      use existing saved draft validation on both create and edits. Verify
      legacy proposal and saved edit behavior.
- [ ] Document `reaction_added`, `reactions:read`, existing message
      subscriptions and history scopes for verification, and `chat:write` where
      replying or DMs are enabled. Drive the creation and editing flow in
      `pnpm dev:sandbox` and check Storybook. On the private test app, verify
      root and reply reactions, repeat reactions, a logged-in active and resumed
      session on each supported provider, pause/reconnect, a late Slack reply
      read by the tool, and the reactor DM on a receiving device. Run the legacy
      Slack message automation integration suite and verify its test-message
      activation in the same private app.
- [ ] Run the applicable
      [CONTRIBUTING checks](../../../CONTRIBUTING.md#verification):
      `pnpm check:fix`, `pnpm typecheck`, `pnpm test`, `pnpm test:integration`,
      `pnpm test:storybook`, `pnpm check:prisma-schema`, and `pnpm check`.
      Record sandbox and private Slack results in the PR separately from mocked
      integration results.

## Follow-up work

Use the same saved binding for explicit Slack follow-ups. Require a verified
human mention and an unambiguous session target, deduplicate the Slack event,
and reuse the existing session turn dispatch. Ordinary chatter and bot replies
should never enqueue a turn. Add draft approval as a separate product flow with
an immutable destination and a final human send action. These build on the first
release and have separate rollout and verification.
