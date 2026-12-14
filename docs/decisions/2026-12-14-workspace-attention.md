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

Starting or running sessions stay in Working even if the PR closes or merges.
With no active session or outstanding request, a closed or merged PR goes to
Done even when background processes are running. A ready workspace without a
chat or other action also belongs in Done. At rest, concrete recovery steps and
PR decisions come first. Only a supported action from the current final reply
can add another reason to step in. A model may summarize the action. It cannot
approve it, send a reply or start work.

Order the visible needs by when they arose. Reading or streaming progress does
not reorder them. If an older status has no recorded start time, use workspace
creation time as a stable fallback. Read state belongs to the browser and tracks
each request independently of transcript or mail activity.

Mark done retires a specific model suggestion by chat and turn ID. This lets
someone correct a false positive without sending a message or clearing a
different turn's request. A new turn can still raise a new suggestion.

## Consequences

Done includes completed conversations without PRs. It says nothing about whether
someone has read the result or whether local edits can be discarded. Background
processes still require archive warnings and their existing cleanup rules. An
idle dev server alone does not create an action.

A missing or rejected inference can leave an ordinary request in Done. Explicit
forms, permissions and plans remain available independently of metadata
generation. Selecting a workspace opens its existing conversation. Answering can
move the row while leaving the conversation open.
