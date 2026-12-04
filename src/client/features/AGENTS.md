# Client Features

Each feature owns its components, hooks, and helpers.

## Public API

Cross-feature imports use the feature's top-level `index.ts`; nested sub-barrels
stay private. The same holds for `src/client/components/`, `hooks/`, `layouts/`
and root modules such as `src/client/root.tsx`; their few path imports, such as
the sidebar's lazy split points, are listed in `clientShellDeepImports` in
`.dependency-cruiser.cjs`. Routes are composition code and may import feature
internals directly. `src/client/lib/` imports no features, components or hooks,
and `src/components/ui/` imports no app components, hooks or features.
`pnpm deps:check` enforces all of this for static and dynamic imports. Tests and
stories in those shell directories may import feature internals, and
design-system stories may use app components; nothing else is exempt.

Add a barrel when another feature needs it, not before. Widen it only for an
intentional public capability, not to expose an internal helper to one caller.

## View and container

- A view component takes data and callbacks through props, so Storybook renders
  it without tRPC handlers.
- A container component or feature hook owns tRPC queries and mutations, cache
  writes and effects, and passes the results to the view.
- Pure derivations (status, label or variant mapping, sorting, grouping,
  formatting) live in plain `.ts` modules with unit tests, such as
  `*-presentation.ts`.

Exemplars: `SlackConnectionsView` and `SlackSettings` in
`slack/slack-settings.tsx`, `CodexAccountsView` in
`codex-accounts/codex-accounts-settings.tsx`, `SearchDialog` and `GlobalSearch`
in `search/`, and `kanban/board-view.ts`.

## Shared code

When multiple features need the same code:

- Pure utility → `src/client/lib/`, which also holds the tRPC client and the
  workspace query cache ([guide](../lib/AGENTS.md)).
- Feature-agnostic React hook → `src/client/hooks/`, beside the workspace cache
  readers the lib guide names. A hook about one domain belongs to its feature.
- Shared component → `src/client/components/`. Preserve lazy split points;
  routing `src/client/components/terminal-instance.tsx` through a barrel would
  pull the feature into the lazy chunk.
- A cohesive group with multiple feature consumers and no knowledge of them →
  its own feature, as with `composer`.

`src/components/` is reserved for shadcn/ui. Follow the shared
[UI verification requirements](../../../CONTRIBUTING.md#verification).
