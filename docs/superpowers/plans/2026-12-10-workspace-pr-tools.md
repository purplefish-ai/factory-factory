# Workspace PR Tools Implementation Plan

> Use the execution workflow selected for the implementation session. The
> checkboxes track deliverables and verification.

**Goal** — Let workspace agents register and verify PR associations, including
for work done on subagent branches.

**Architecture** — The Workspace MCP adapter calls scoped application operations
through trusted-local tRPC. The workspace capsule owns the association, the
GitHub capsule owns reads and refresh, and the existing monitoring path consumes
attachment events.

**Tech stack** — TypeScript, Zod, stdio MCP, tRPC, Prisma/SQLite and Vitest.

**Spec** —
[Workspace PR linking and MCP audit](../specs/2026-12-10-workspace-pr-tools-design.md)

## Global constraints

- Reuse `WorkspacePR`, its existing URL equivalence and tombstones, and the
  canonical attachment event. The first release needs no schema migration.
- Keep the workspace grant scoped to a live runtime incarnation. Add PR access
  for ordinary and child workspace sessions with Workspace MCP configured,
  independently of child-workspace settings, Slack and widgets.
- Use the GitHub capsule for application GitHub reads. Keep the GitHub PR
  repository independent of the workspace's saved branch.
- Keep the stdio adapter limited to protocol and transport. Use Zod at every new
  input and output boundary.

## Review focus

- Agent registration may race automatic detection, a repeat call or a human
  detach.
- A stopped incarnation or replaced worktree may still have an outstanding
  request.
- A PR association may exist even when GitHub is temporarily unreachable.
- A native child may see tools from its parent provider, or may inherit only
  instructions.
- A historical link can be a reference to someone else's existing PR, and an
  older merged PR can share a reused branch.

## First release

### 1. Share the agent attachment operation

Files — `src/backend/services/workspace/resources/workspace-pr.accessor.ts`,
`src/backend/services/workspace/service/lifecycle/workspace-pr-snapshot.service.ts`,
`src/backend/services/github/service/pr-snapshot.service.ts`,
`src/backend/orchestration/domain-bridges.orchestrator.ts`,
`src/backend/interceptors/pr-detection.interceptor.ts`.

- [x] Add failing accessor and interceptor tests for concurrent direct detection
      and registration, repeat registration, a detached URL, and a stale
      worktree. Assert one row and one attach event, preservation of a detach,
      and continued explicit human restore.
- [x] Evolve the existing tool-discovered write to return `attached`,
      `already_linked`, `detached` or `workspace_unavailable`, with a `prId` for
      a stored row. In the transaction check READY status and the captured
      worktree, check equivalent URLs including tombstones, then insert if
      eligible. Keep the scheduler's independent discovery-claim checks.
- [x] Route direct tool result and recovered URL attachments through that
      operation. Refresh and publish the attachment event only for a new link.
      Return `synced` or `pending` for a stored active link according to the
      refresh result or existing snapshot. Keep the manual attach and restore
      behavior.
- [x] Run the accessor integration tests and focused interceptor suite. Include
      a GitHub fetch failure after a successful write and verify durable
      membership and pending sync.

### 2. Expose the write and read through Workspace MCP

Files — new `src/backend/mcp/workspace-pr-tools.ts` and
`src/backend/trpc/workspace-pr-tools.trpc.ts`,
`src/backend/mcp/workspace-mcp-server.ts`, application router and
`src/backend/app-context.ts`, existing ACP runtime-grant wiring and prompt
builder.

- [x] Add route and stdio tests for absent, inactive and wrong-runtime grants,
      extraneous workspace IDs, replay of a previous incarnation, parent/child
      isolation and tools available when child workspaces, Slack and widgets are
      disabled.
- [x] Extend the workspace MCP grant composition with an application-owned
      runtime lookup for PR tools. Bind the grant to session, workspace and
      incarnation. Keep one secret per runtime, clear it on exit or shutdown,
      and check currentness after async lookups and immediately before starting
      the attachment write. Scope the transport endpoints to trusted-local
      requests with the grant. Do not accept a workspace ID in tool input.
- [x] Advertise and dispatch the PR tools from one definition per tool. Add
      typed GET/POST framing reuse for these tools and the stdio server. Reuse
      the existing GitHub PR URL parser with a strict canonical-path check and
      return a structured result with URL, ID and outcome. Return useful typed
      tool errors for detached and unavailable targets.
- [x] Add a narrow workspace read for `list_linked_pull_requests`. Page by
      stable PR ID with a default of 20 and a maximum of 50. Return URL, local
      PR ID, number, title, PR state, sync status and the next cursor. Exclude
      detached rows and observation blobs. Test paging and confirm zero GitHub
      requests.
- [x] Add a short conditional instruction at session launch to register the
      exact URL after successful creation and report the URL to the owning
      session when the tool is unavailable. Verify tool discovery and calls in
      Claude and Codex, including an off-branch native subagent and a separate
      Factory Factory child workspace. Record actual provider support in
      verification. Use an end-to-end test of the owning-session fallback for
      providers that omit child tool access.

## Follow-up releases

### 3. Repair demonstrated automatic-capture gaps

Files —
`src/backend/services/session/service/acp/acp-native-session-tracker.ts`,
`src/backend/services/session/service/events/subagent-tool-events.ts`,
`src/backend/services/session/service/events/acp-event-processor.ts`, and
relevant interceptor tests.

- [ ] Reproduce a saved-command case whose normalized result currently parses
      but whose live log lacked detection. Capture sanitized outcome codes
      across the adapter, collector and interceptor. Use provider mode, tool
      call identity and outcome for diagnostics. Keep commands and raw outputs
      out of logs.
- [ ] Fix the first demonstrated boundary loss and replay the fixture end to
      end. Cover live events across turn end or restart, suppression of replayed
      events, and duplicate terminal updates. If the original wire event cannot
      be reconstructed, start by adding the outcome instrumentation and use a
      live reproduction before changing that boundary.
- [ ] Add a separate fixture for a creation with no URL followed by an
      exact-head lookup. Reuse the narrow recent-PR helper where repository,
      head, base and trustworthy interval are available. Test ambiguous matches,
      unrelated URLs and stale context. Leave ambiguous items for explicit
      linking or preview.

### 4. Offer historical recovery with a preview

- [ ] Add a trusted-local operator entry point that takes explicit workspace
      IDs, a time range and a candidate limit. Read saved parent and native
      child history through provider-owned readers or narrow extensions to them.
      Return a preview with workspace, URL, evidence source, time, and whether
      it is already linked, detached, eligible or ambiguous. Bound file and
      GitHub work. The preview makes no local writes.
- [ ] Prefer a paired creation command and result plus matching GitHub metadata.
      A narrow creation attempt and a subsequent exact repository/head/base
      lookup can corroborate a missing URL when GitHub creation time uniquely
      matches the recorded execution. Treat bare annotations and prior or
      ambiguous matches as review-only evidence.
- [ ] Apply only selected preview rows after re-reading the evidence and
      workspace context. Reuse the detach-preserving attachment operation and
      refresh path. Report outcomes per row and make retries idempotent.
- [ ] Test sanitized fixtures covering the three evidence patterns in the audit
      and both older references. Run an operator preview on the five audited
      workspaces and reconcile its results with the 17 known misses before any
      apply.

## Delivery checks

Run the co-located MCP, PR accessor, interceptor, ACP event and application
composition suites as each task lands. For implementation handoff, follow
[contributor verification](../../../CONTRIBUTING.md#verification) from the repo
root, including integration checks and an in-app run showing the association in
the existing workspace PR menu. The nearest runtime and PR guides should record
the tool surface, lifecycle scope and detach invariant.

The first release also includes child tool registration cleanup and the
single-call linked Linear issue read. The browser witness uses scripted Claude
and Codex providers, including a native Claude child reporting the exact URL to
its owning session. Follow-up work covers live automatic capture and historical
recovery.
