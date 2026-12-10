# Session events module

Applies what an ACP runtime reports to the session: provider updates to the
transcript and runtime state, permission requests to the queue of requests shown
to the user, and subagent changes to viewer notifications. The
[capsule guide](../../AGENTS.md) covers the capsule, and `../../modules.ts`
describes this module in one line. This guide so far covers permission requests,
subagent notifications, thought chunks, a failed turn's error and what replay
suppression lets through. Bare file names below are in this directory; paths
that start with `src/` are from the repository root.

## Owns, and does not own

The module owns provider notices, live hook activity, which permission bridge
each session uses, which requests are answered automatically, which pending
request the user is shown, the throttling of subagent notifications, and keeping
a failed turn's error through background activity. It does not own:

- The bridge's implementation, elicitation forms and the runtime's handlers:
  `../acp/acp-permission-bridge.ts`, `../acp/acp-elicitation.ts`.
- The pending request kept for replay: `../store/`. It lives in memory, so it
  survives a viewer reconnect while the session exists but not a server restart.
- The user's reply: the `permission_response` handler in `../chat/`.
- Cancelling a session's pending requests when it stops or is deleted: the
  `sessionScope` participant in `../lifecycle/session-scope.ts`.
- The child sessions, their transcripts and activity:
  `../acp/acp-native-session-tracker.ts`.
- Translating provider updates into transcript deltas:
  `src/shared/acp-protocol/session-update-translator.ts`.

## Public surface

The capsule barrel exports the singletons `acpEventProcessor` and
`sessionPermissionService`, built in `../composition/session-core-services.ts`.

## Invariants

- When permission requests overlap, the newest is shown, and answering it shows
  the newest one still waiting; an answer to an older or unknown request never
  clears the one shown. `session.permission.service.test.ts`.
- A captured question with a tool-use ID and a current provider identity
  publishes its outcome at the original tool use or permission request. Invalid
  or cancelled requests produce cancelled rows.
  `session.permission.service.test.ts`.
- Codex async elicitation outcomes appear at submission time in the live
  transcript. Codex steers the answer after accepting the form response, so its
  rollout is the durable record of delivery.
  `session.permission.service.test.ts`.
- An adversarial-review session's permission requests are never shown or
  answerable: each is rejected with its reject option, or cancelled if it has
  none. `session.permission.service.test.ts`.
- A turn that ended with a provider error keeps the session in its error state
  while background tasks start and stop.
  `acp-event-processor.subagents.test.ts`.
- A subagent's `updated` notifications are sent at most once every 250 ms,
  `created` and `completed` at once, and clearing the session's state sends the
  pending ones. `subagent-change-coalescer.test.ts`,
  `acp-event-processor.subagents.test.ts`.
- A session's thought chunks are merged for at most 25 ms and written before its
  next written update, runtime event, replayed user message or turn end, so
  transcript order is unchanged. `acp-event-processor.text-streaming.test.ts`.
- ACP text chunks with an explicit message ID share a row until the next message
  or turn. Tool calls can interrupt delivery of one assistant message. Without
  an ID, consecutive assistant chunks share a block and each non-empty replayed
  user chunk starts a prompt. `acp-event-processor.transcript.test.ts`.
- While history replay is suppressed, usage, plan and session info updates still
  reach the session, so one attached after a backend restart shows its context
  occupancy and can compact. `acp-event-processor.replay-suppression.test.ts`,
  `acp-event-processor.notices.test.ts`.
- Provider history replay can rebuild the transcript when local hydration is
  unavailable. Replayed tool updates never reach interceptors or start live tool
  timers, including when startup buffers them until resume finishes.
  `../acp/acp-client-factory.test.ts`.
- PR recovery can use an invocation window only when a live native Claude tool
  has Bash metadata and its raw pending or in-progress announcement is still
  tracked. The adapter records timing before startup buffering and sends only
  the absolute home and a repository-override flag alongside the raw update.
  `acp-event-processor.interceptors.test.ts`,
  `../acp/acp-session-negotiation.integration.test.ts`.
- Structured provider warnings retain their identity and revision in the
  transcript. Reconnect revisions update one row, and nonempty response text,
  reasoning, tool updates, plan updates or successful prompt completion can mark
  recovery. `acp-event-processor.notices.test.ts`.
- Standard ACP notices reach current viewers outside the transcript, including
  during session setup or while idle. Events explicitly marked as history are
  discarded. `acp-event-processor.notices.test.ts`,
  `../acp/acp-session-negotiation.integration.test.ts`.

- Codex hook starts publish live chat activity through session reloads.
  Successful hook completion clears its activity quietly. Normal turn completion
  clears turn-scoped activity, and unmatched starts expire after ten minutes.
  Neither implies a hook outcome. Reported failures and interruptions leave a
  provider notice. `acp-event-processor.notices.test.ts`.
- PR recovery requires a matching READY workspace and worktree and honors
  detach. A bare create with no URL requires an exact-head view from the same
  child and runtime that agrees with the unique GitHub match for the workspace
  origin and creation interval.
  `src/backend/interceptors/pr-create-fallback.test.ts`.

## Map

- `acp-event-processor.ts`: `AcpEventProcessor`, one runtime event handler per
  session; `acp-replay-policy.ts` decides which events replay suppression drops,
  and `acp-thought-buffer.ts` buffers thought chunks.
- `acp-message-stream.ts`: assistant text delivery and replayed user chunks.
- `acp-hook-activity.ts`: tracks active hooks and records unsuccessful outcomes.
  `../acp/codex-hook-relay.mjs` ships with the app and forwards live hook events
  the pinned adapter otherwise drops.
- `acp-provider-notices.ts`: sends advisory notices and tracks reconnect
  incidents.
- `session.permission.service.ts`: bridges and the shown request.
- `subagent-change-coalescer.ts`: subagent notifications;
  `subagent-tool-events.ts` collects a subagent's tool calls for interceptors.
- `session-work-state.ts`: the runtime's work state.

## Checks

`../acp/acp-compaction.manual.integration.test.ts` compacts a disposable session
of each real provider, then checks its usage, progress, boundary and recall; it
runs only with `RUN_REAL_PROVIDER_COMPACTION_TESTS=1`.
