# Inline agent widgets: release

Claude Code and Codex can publish compact, read-only A2UI v1.0 cards into the
main transcript through a workspace MCP tool. Tasks 1 to 3 (protocol, durable
transcript entry, renderer) are merged; the client draws the cards with a local
renderer instead of the A2UI SDKs
([decision](../../decisions/2026-12-05-agent-widgets-use-a-local-renderer.md)).
The feature is still a sandbox prototype: it runs only with
`FF_SANDBOX_SCENARIO` and `FF_A2UI_SPIKE` set. The plan's earlier tasks are in
`git show 4549a7585:docs/superpowers/plans/2026-12-01-inline-agent-widgets.md`.

Design limits for the first release: one immutable surface per publication with
a plain-text fallback that older viewers show; a host-controlled catalog; no
network assets, executable HTML, arbitrary CSS, updates or actions.

## Task 4: prove and release

- [ ] Drive both scripted provider scenarios in
      `pnpm dev:sandbox --restartable`: tool availability, one visible widget,
      the same row after browser reload, a new viewer and a server restart, the
      rich card in current archive readers and the fallback in older ones, and
      replay and paging with the maximum number of widget rows.
- [ ] Verify a representative prompt with the pinned Claude Code and Codex
      adapters where credentials allow, recording versions, sizes and
      screenshots.
- [ ] Run `pnpm typecheck` and `pnpm check`, record skipped checks, and update
      the module guides for ownership and the archive invariant.
- [ ] Enable the feature behind a release flag once the replay, rollover and
      mixed-version checks are green.

Review focus: a lost acknowledgment leaves a single durable row and a
conflicting retry errors; a late request from a departed runtime never creates a
row.
