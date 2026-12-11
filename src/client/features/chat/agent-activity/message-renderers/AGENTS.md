# Message renderers

A new agent widget component needs the shared schema
(`src/shared/acp-protocol/protocol/widget-surface.ts`) and the resolver
(`widget-surface-tree.ts`) together: the resolver's `default` branch returns
nothing, so typecheck does not catch a missing case.

## Decisions

- [Agent widgets use a local renderer](../../../../../../docs/decisions/2026-12-05-agent-widgets-use-a-local-renderer.md)
