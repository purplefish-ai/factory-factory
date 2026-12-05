# Agent widgets use a local renderer

Decided on 2026-12-05; the original design is in
[the inline agent widgets plan](../superpowers/plans/2026-12-01-inline-agent-widgets.md).

## Context

Agents publish widgets as A2UI v1.0 surfaces, and the client rendered them with
the official `@a2ui/react` and `@a2ui/web_core` SDKs at 0.16.1. The catalog we
support is small: Text (body and caption), Column, Row and Card from the basic
catalog, and our own TestRunReview card. The shared schema already validates
each surface before it reaches the client: a static tree of at most 64 nodes and
depth 12, unique IDs, and string bindings into a flat data model.

For that catalog, the SDKs added 19 packages to the lockfile and a 417 KB (110
KB gzip) lazy client chunk. They also required Zod 3 (`zod@3.25.76`) beside the
application's Zod 4, which needed a local patch for GHSA-mrhx-c7xc-m3w5, a
`.pnpmfile.mjs` hook to drop the SDK's Zod peer requirement, and a regression
test for the patch.

## Decision

The client renders widgets with a local renderer
(`src/client/features/chat/agent-activity/message-renderers/`) and depends on no
A2UI package. The wire format stays A2UI v1.0, so agents publish the same
surfaces and archived transcripts written before the change render unchanged.
The renderer resolves `@path` bindings from the data model's own string values,
never from inherited or reserved keys, and renders every string as text. A
surface it cannot resolve in full shows the publication's plain-text fallback.

## Consequences

- The SDK packages, the second Zod, its patch, the pnpm hook and its tests are
  gone, and the widget chunk holds only our renderer and the TestRunReview card.
- A larger catalog means extending the local renderer and the shared schema
  together; nothing upstream adds components for us.
- A2UI features beyond the catalog (updates, actions, remote catalogs, Markdown)
  were already rejected at publish and are not available to add by upgrading.
- The schema now also rejects `prototype` as a data model key, as the renderer
  does, so every accepted publication renders. Widgets have only shipped behind
  the sandbox flag, so no stored transcript is expected to hold that key.
