# Inline Agent Widgets Implementation Plan

> **For agentic workers:** Use superpowers:subagent-driven-development or
> superpowers:executing-plans to implement this plan task by task. Steps use
> checkboxes for tracking.

**Goal** — Claude Code and Codex can publish compact, read-only A2UI cards in
the main Factory Factory transcript, with the same card after reconnect,
restart, and archival.

**Architecture** — Agents publish one complete A2UI v1.0 surface through a
workspace MCP tool. The session capsule validates and owns the durable
transcript entry. The chat socket sends it through existing delta and replay
framing, and a lazy React renderer renders it using a locally registered
catalog.

**Tech stack** — TypeScript, Zod, ACP, stdio MCP, tRPC, Prisma/SQLite, React,
A2UI Web Core and React SDK, Vitest, Playwright.

## Design agreed for the first release

- One immutable surface per successful publication, with a short plain-text
  fallback. Ship behind a server feature flag in main chat. Keep archived rows
  read-only.
- Use A2UI 1.0 wire envelopes. Begin with Text, Column, Row, and Card. Expand to
  richer cards through a versioned Factory Factory catalog when there are
  concrete workflows. The permitted initial subset includes plain text, body and
  caption variants, and read-only string bindings at a single top-level key.
- The host controls the catalog and styling. Accept no network assets,
  executable HTML, arbitrary CSS, function calls, remote catalog loading,
  updates, or actions in the first release. A later click may draft a follow-up
  in the composer. Sending that draft remains an explicit user action.
- MCP gives both existing providers structured input and validation feedback. A
  Markdown fence makes a disposable demo and complicates streaming and durable
  interpretation. A negotiated ACP extension offers a future typed path when
  both provider adapters support it.
- Use ordinary assistant text with an optional, validated widget field on the
  production wire, history pages, and archives. Older viewers already know how
  to display the text. Current viewers retain that same text when widget
  metadata is invalid or unsupported.
- A2UI v1.0 is the protocol version. The spike targets published package version
  0.16.1 for both official JavaScript packages, with React 19 and Zod peer
  compatibility checked before dependency adoption.

[A2UI v1.0 specification](https://a2ui.org/specification/v1.0-a2ui/) ·
[Official SDKs](https://a2ui.org/concepts/sdks/) ·
[ACP extensibility](https://agentclientprotocol.com/protocol/v1/extensibility)

## Prototype and evidence

The prototype runs only in the dev sandbox with `FF_A2UI_SPIKE=1` and uses a
single-process JSON sidecar in the isolated app data directory, with at most 16
widgets per provider conversation. It sorts by timestamp, uses the dedicated
`widget_surface` row type for a matching client and server, and uses a live
snapshot followed by normal replay. Archive snapshots can include a hydrated
card. The prototype exercises the actual workspace MCP tool and the official
React renderer. Its scripted provider fixtures stand in for real models. The
production tasks below specify the storage, ordering, and compatibility work.

## Review focus

- Lost acknowledgment must leave a single durable row, and a conflicting retry
  must return an error.
- A revoked or promoted runtime needs explicit admission semantics. A late
  request from a departed incarnation must never create a new row.
- If provider history catches up during widget commit, the ordering anchor and
  hydration merge must keep one widget in a stable position.
- Legacy or partially unsupported archive payloads need a bounded plain-text
  fallback.
- Large, invalid or cyclic component graphs must not block rendering of nearby
  chat rows.

## Task 1 · Validate a bounded surface

**Files.** Add `src/shared/acp-protocol/protocol/widget-surface.ts` and
co-located tests. Extend `messages.ts`, `archived-message-schema.ts` and their
existing tests.

**Contract.** Export `WidgetSurfaceSchema` and `WidgetPublicationSchema`. The
publication carries `publicationId`, `fallback`, and `surface`. The production
wire row uses `type: 'assistant'`, ordinary escaped fallback in
`message.content`, and optional `widget: WidgetPublication`. Decode invalid
widget metadata as absent while preserving the assistant row. The app assigns
the durable transcript row ID. Use strict Zod objects with an exact catalog
allowlist.

- [ ] Write failing tests for a valid `createSurface`, expired protocol/catalog
      version, unsafe or unresolved data binding, duplicate IDs, disconnected
      nodes, cycles, excessive depth, excessive text and unknown properties.
      Check live-frame and archive schema round trips, including a legacy parser
      that strips the optional field and a current parser that drops only
      invalid metadata. Cover URL autolinks, image syntax and HTML-shaped
      fallback text with the current and last supported renderer.
- [ ] Run `pnpm exec vitest run src/shared/acp-protocol/protocol` and confirm
      the new tests fail for the missing contract.
- [ ] Implement the bounded graph validator. Begin with a 24 KiB serialized
      publication, 64 components, depth 12 and 512 characters for fallback.
      Verify a stable key, exactly one root, unique IDs, single-parent
      references and that the entire graph is reachable.
- [ ] Re-run the protocol tests and commit the contract when green.

## Task 2 · Publish, persist, and restore

**Files.** Add a widget resource in `src/backend/services/session/resources/`
and a session module for orchestrating accept, persistence and restoration.
Update `prisma/schema.prisma` with an owned migration,
`src/backend/mcp/workspace-mcp-server.ts`, session service composition, and the
shared transcript hydration and archival paths.

**Contract.** `publish_widget({ publicationId, fallback, surface })` returns
`{ widgetId }` or a bounded repairable tool error. The same publication key in
the same provider conversation with identical normalized content returns the
prior ID. A conflict fails. Derive session, workspace, provider conversation and
incarnation from the server-owned grant. Treat the widget as a session-local
transcript entry anchored to its originating conversation.

- [ ] Write failing tests for same-key retries, conflicting retries, grant scope
      and revocation, browse-only runtime, no current provider identity, and a
      committed write with a missed broadcast. Add close and rollover races at
      the admission drain, archive file write, archive row commit and provider
      identity update. Add a cold rollover with no viewer, a missed broadcast, a
      load/write race and simultaneous old and new viewers.
- [ ] Verify the failing tests with the focused session resource, MCP and
      hydration suites.
- [ ] Reuse runtime grant creation and revocation with a widget-specific scope.
      Share the session lifecycle gate with publication, close and rollover.
      Close admission and drain admitted publications before either operation
      snapshots history. Recheck live session and provider identity in the
      insert transaction. Use a unique key on session, provider conversation and
      publication ID. Persist before emitting a delta, and reconcile a durable
      entry if broadcast was missed.
- [ ] Before promising mid-turn placement, verify that both adapters expose a
      live workspace MCP call ID and that both history projectors preserve the
      call ID and publication key from tool input. Use that match and a durable
      publication sequence as the preferred anchor. If either adapter cannot
      prove the match, use a stable Factory Factory turn marker for both
      adapters and render widgets at the end of their originating turn. Choose
      the fallback before live publication so the row never changes position on
      replay. Merge after provider projection and preserve local entries through
      in-flight history rebuilds. Verify against both recorded provider
      histories, including queued turns, paging and resume.
- [ ] Use the existing session publisher with the assistant row and its optional
      widget field. Apply the same projection to live events, replay, history
      pages and closed-session reads. Rehydrate old-identity records before
      taking the archive snapshot, even when no viewer loaded the session. Keep
      widget rows out of provider history proof and explicitly exclude them from
      rollover survival. Make the archive file and archive-row writes retryable
      under a stable archive identity, then advance provider identity with the
      existing compare-and-set. Retain the old association until the archive and
      cutover commit.
- [ ] Run focused session/MCP tests and `pnpm check:prisma-schema`. Commit the
      vertical server path when green.

## Task 3 · Render in the main transcript

**Files.** Add a lazy widget renderer and focused tests and stories under
`src/client/features/chat/agent-activity/message-renderers/`. Wire it from
`assistant-message-renderer.tsx` and the closed-session transcript path.

**Contract.** Render a validated `WidgetPublication` using a locally registered
static catalog. Scope SDK processor state and identifiers to the durable row. A
virtualized row can unmount and recover from the stored snapshot. Keep the
fallback visible during lazy loading or if renderer processing fails.

- [ ] Write failing tests for visible literal and bound strings, unsupported or
      failed renderer fallback, neighboring messages, and remount through
      transcript virtualization. Add a story for a test summary card.
- [ ] Run the targeted renderer and transcript tests before implementation.
- [ ] Pin the validated packages and check the lockfile, `pnpm peers check` and
      a frozen install for React 19, SDK Zod 3 and application Zod 4 under the
      existing intake policy. Keep the renderer in a lazy client chunk and
      measure it in a production build. Map only permitted components and render
      text literally.
- [ ] Run renderer tests, `pnpm test:storybook` and mobile browser checks.
      Verify replayed and closed-session rendering. A current reader shows the
      same rich, read-only card after both ordinary close and cold provider
      rollover. Older readers and invalid widget metadata show the literal
      fallback. Cover these paths in
      `session-workflow-finalizer.history.test.ts`,
      `session-provider-identity.service.test.ts` and
      `closed-session-transcript-view.test.tsx`. Commit the renderer when green.

## Task 4 · Prove and release

- [ ] Drive both scripted provider scenarios in
      `pnpm dev:sandbox --restartable`. Confirm tool availability, successful
      publication, one visible widget, identical row on browser reload, new
      viewer and server process restart, and a retained plain-text archival
      representation. Exercise aggregate replay and paging with a long
      transcript containing the maximum allowed number of widget rows.
- [ ] Verify a representative prompt with the pinned Claude Code and Codex
      adapters where credentials and provider access are available. Record exact
      provider/fixture boundaries, package versions, size measurements and
      screenshots.
- [ ] Run `pnpm check:fix`, `pnpm typecheck`, the applicable test suites and
      `pnpm check`. Record any skipped checks or failures and update the nearest
      module guides for ownership and the archive invariant.
- [ ] Enable the feature through the documented release flag after the replay,
      rollover and mixed-version checks are green.
