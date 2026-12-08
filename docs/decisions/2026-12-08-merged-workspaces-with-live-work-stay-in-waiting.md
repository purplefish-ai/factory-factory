# Merged workspaces with live work stay in Waiting

## Context

A merged or closed PR used to send a workspace's card to Done unless an agent
turn was running. The precedence was deliberate (#2063 restored it from the
older column derivation), but it hid two kinds of unfinished business:

- processes the workspace still runs: agent background shells (test loops,
  servers) and the dev server, which "working" deliberately ignores because a
  shell may be a permanent preview server;
- an agent waiting on the user: a permission request, question or plan approval.

Both leave something the user must act on behind a Done card, and the running
processes keep costing memory and CPU on the machine.

## Decision

- A pending request is derived before the terminal PR reason, so it shows in
  Waiting. A session error still yields to a merged or closed PR: an old crash
  is not a reason to keep a finished workspace open.
- A merged or closed PR with background processes reads
  `BACKGROUND_PROCESSES_RUNNING` ("Merged · background processes running" or "PR
  closed · background processes running") in Waiting. Background processes are a
  session summary's `backgroundTaskCount` (every running agent background task,
  shells included) or a `STARTING`/`RUNNING`/`STOPPING` dev server.
- Background processes change only the terminal case. Before a PR is merged or
  closed they never replace a reason, so a dev server cannot mask "Ready to
  merge" the way the removed `DEV_SERVER_RUNNING` did.

Rejected:

- Counting shells as working: a preview server would hold a card in Working
  forever and claim the agent is busy.
- Stopping background processes when a PR merges: they may be the user's, and
  only the user knows whether they are still needed.

## Consequences

A crash that skips graceful cleanup can leave a dev server row `RUNNING` with a
dead pid. Startup recovery now probes each `RUNNING` row's pid and fails the
dead ones, so a stale row cannot pin a merged card in Waiting; a live pid is an
orphaned dev server still running and correctly keeps it there.

The same signal is the one an idle-session reaper must respect: a session with
background work is never stopped behind the user's back. Processes started by
hand in a terminal are not seen; a worktree process scan could add them later.
