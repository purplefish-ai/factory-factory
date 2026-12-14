# Group workspaces by what needs a response

This supersedes
[Merged workspaces with live work stay in Waiting](2026-12-08-merged-workspaces-with-live-work-stay-in-waiting.md).

## Context

A person switching between workspaces needs to know where to intervene. An async
question can stay open while the agent makes progress. A finished research task
may never have a pull request. An idle preview server may be intentional.
Grouping by agent activity alone hid real questions and put completed work in
the same queue as blockers.

## Decision

Project each workspace into a single group from its current status reason. Needs
attention keeps the wire key `WAITING`. Explicit requests take precedence over
activity and PR state inside a ready workspace. A request keeps its chat,
identity and timestamp across progress updates. The provider determines whether
work can continue while the request is open.

Starting a session or running a foreground prompt keeps the workspace in Working
unless it has an explicit request. Treat a running chat as background work only
when the provider confirms the prompt is over and still reports an active goal,
subagent or non-shell task. Require this evidence for every running chat. Older
snapshots with missing details retain foreground priority.

After a completed reply, these jobs can coexist with a recovery step, a PR
decision or a supported action from that reply. Show the action first. A
provider limit can require recovery before the remaining jobs stop. A queued PR
update still takes precedence over stale PR facts. Passive checks and queued
delivery never create a request on their own or hide a separate decision from a
completed reply. A model can summarize the decision. It cannot approve it, send
a reply or start work.

Closing or merging a PR retires PR-specific work. Other requests, session errors
and actions keep their place. With no action left, ongoing agent jobs stay in
Working. A live preview server or shell alone allows Done, including after a
merge. A ready workspace without a chat or other action also belongs in Done.

Work at rest without a PR is not Done while its worktree differs from the base
branch. Uncommitted edits, untracked files or commits the base branch lacks need
someone to review, ship or discard them, so the workspace goes to Needs
attention. A reply's own action, a session error and running jobs still come
first; a foreground working or starting session outranks even a merged or closed
PR. Otherwise a merged or closed PR settles its branch, and an open PR reports
its own state. A follow-up that dismisses a merged or closed PR does not reopen
the question for its commits: a squash merge leaves them absent from the base
branch, so after any PR only uncommitted edits count. Placement reads Git stats
from the snapshot and never spawns `git` on a read. Reconciliation refreshes
them, and the end of every turn recomputes them past a cache the watcher may not
have invalidated yet. Stats not yet computed leave the workspace in Done, since
a guess would move cards on every cold start.

Order the visible needs by when they arose. Reading or streaming progress does
not reorder them. If an older status has no recorded start time, use workspace
creation time as a stable fallback. Read state belongs to the browser and tracks
each request independently of transcript or mail activity.

Mark done retires a specific model suggestion by chat and turn ID. This lets
someone correct a false positive without sending a message or clearing a
different turn's request. A new turn can still raise a new suggestion.

## Consequences

Done includes completed conversations without PRs only when they left no
changes. It says nothing about whether someone has read the result. A merged or
closed PR can still leave stray local edits, which archive confirmation guards.
Files a setup script creates outside `.gitignore` count as changes too. There is
no Mark done for changes: ship, discard or archive them. Background processes
still require archive warnings and their existing cleanup rules. An idle dev
server alone does not create an action.

A missing or rejected inference can leave an ordinary request in Done. Explicit
forms, permissions and plans remain available independently of metadata
generation. Selecting a workspace opens its existing conversation. Answering can
move the row while leaving the conversation open.
