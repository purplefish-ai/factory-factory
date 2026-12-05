# Message renderers

How one transcript row renders: assistant text, thinking, results, provider
notices, lifecycle rows, answered questions and agent widgets. The
[chat guide](../../AGENTS.md) covers the transcript around them.

## Agent widgets

Agents publish A2UI v1.0 surfaces through `publish_widget`; the shared schema
(`src/shared/acp-protocol/protocol/widget-surface.ts`) validates them at
publish, on the wire and in archived rows. `widget-surface-renderer.tsx` draws
them in a lazy chunk with no A2UI package: `widget-surface-tree.ts` resolves the
basic catalog's tree from `root`, and `test-run-review-card.tsx` is the
TestRunReview card. A new component needs the schema and the resolver together.

Invariants:

- Every widget string reaches the DOM as a text node, never as HTML.
  `widget-surface-renderer.test.tsx`.
- `@path` bindings read only the data model's own string values, never an
  inherited, accessor or reserved key (`WIDGET_RESERVED_DATA_KEYS`, which the
  schema also rejects in the data model). `widget-surface-tree.test.ts`.
- A surface that does not resolve in full (unknown component, missing child or
  binding, cycle, more than the schema's component or depth limit) shows the
  publication's plain-text fallback and logs `a2ui-widget-processing-failed`.
  `widget-surface-renderer.test.tsx`, `widget-surface-tree.test.ts`.
- Archived rows written before the local renderer render the same way.
  `widget-surface-renderer.test.tsx`.

## Decisions

- [Agent widgets use a local renderer](../../../../../../docs/decisions/2026-12-05-agent-widgets-use-a-local-renderer.md)
