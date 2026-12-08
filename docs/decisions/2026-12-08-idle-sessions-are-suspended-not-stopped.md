# Idle sessions are suspended, not stopped

## Context

Every live agent session holds its ACP adapter, the provider CLI and its MCP
servers, 400-800 MB together, until someone stops it or archives the workspace.
On a busy machine a dozen idle sessions, some from workspaces whose PRs had
merged a day earlier, held about 5 GB. Nothing reclaimed them.

Other harnesses reap idle sessions on a fixed clock (t3code and OpenClaw's Codex
harness both use 30 minutes). t3code counted only user turns as activity, so it
killed sessions whose background shell was still running and the resumed agent
lost the shell's result. It also first reused its destructive stop for reaping.

## Decision

- A suspend is its own path, `suspendIdleSession`, not a user stop. It keeps the
  message queue (a stop clears it, which would drop a message sent during the
  suspend), PR delivery (a user stop pauses it), ratchet sessions (a deliberate
  stop finalizes them) and the transcript, and writes no lifecycle row.
- Activity is any runtime change, pending request or committed message. Any
  background task, subagent or goal blocks suspension, shells included, and so
  does a shell anywhere under the adapter in the process table: stopping the
  adapter's process group would kill them.
- Every check runs before the stop is reserved, never under it: reserving
  advances the stop generation and its release resets dispatch claims, steers
  and retries, so a suspend that declined under the reservation would still cut
  short a turn or dispatch already in flight. The async recheck (still past the
  threshold, nothing under the adapter) runs first; a synchronous check (prompt
  slot, queue including a batch being dispatched, dispatch claim, steer or
  retry, pending request, background work) runs in the same tick as the
  reservation, which fences anything later. Anything queued meanwhile is
  dispatched afterwards, which restarts the runtime.
- Thresholds: the user's setting (30 minutes by default, or off), at most 10
  minutes once every PR of the workspace is merged or closed, at most 5 for a
  browse-only runtime.

Rejected:

- Reusing `stopSession` with a quiet reason: it clears the queue twice and
  finalizes ratchet sessions.
- Counting only user turns as activity: t3code's failure.
- A global cap on live sessions instead of a clock: it would stop a session in
  use to admit another; it may still come later on top of this.

## Consequences

A shell anywhere under the adapter blocks suspension, so an MCP server started
through `sh -c` or `npx` keeps its session awake. That errs toward keeping a
session; the tracker's background work is the primary signal.

More sessions start through `loadSession`, which replays the stored
conversation; the known differences between a live and a reloaded transcript are
listed in `upstream-recordings.test.ts`. A Claude session whose stored
conversation cannot load starts a new one (`resume_fallback`), as after a
restart. Restarting with ACP `session/resume`, which needs no replay, would make
the first message after a suspend faster.
