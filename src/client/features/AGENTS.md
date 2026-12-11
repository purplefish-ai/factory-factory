# Client Features

## Public API

`pnpm deps:check` enforces the client import boundaries: feature barrels, the
shell, layouts, `src/client/lib/`, `src/client/data/`, the design system and
`src/client/testing/`. Each rule's comment says why.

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

## App shell

`src/client/layouts/app-shell/` ships in the main chunk, so unlike routes it
imports features through their barrels, apart from the lazy split points listed
in `clientShellDeepImports`. A module a feature also needs is shared, not shell:
`src/client/components/app-header-context.tsx` and
`src/client/components/project-selector.tsx` stay where they are.

## Shared code

When multiple features need the same code:

- Pure utility or presentation helper, with no tRPC or query cache →
  `src/client/lib/` ([guide](../lib/AGENTS.md)).
- The tRPC client, query defaults, and the owner of a tRPC resource whose
  readers must share a policy or whose cache others write (its options, hooks
  and cache helpers) → `src/client/data/` ([guide](../data/AGENTS.md)).
- Feature-agnostic React hook → `src/client/hooks/`. A hook about one domain
  belongs to its feature, which exports it when another feature or the shell
  needs it (as `workspace` does `useToggleRatcheting`). `use-workspace-drawer`,
  the workspace breakpoint the shared terminal also reads, stays there; a shared
  tRPC read that no feature owns, such as `use-port-sharing`, goes to
  `src/client/data/`.
- Test or Storybook helper that tests or stories in other directories use →
  `src/client/testing/`; one that backend tests also use → `src/test-utils/`. A
  helper only the tests beside it use stays with them.
- Shared component → `src/client/components/`. Preserve lazy split points;
  routing `src/client/components/terminal-instance.tsx` through a barrel would
  pull the feature into the lazy chunk.
- A cohesive group with multiple feature consumers and no knowledge of them →
  its own feature, as with `composer` and `project-issues` (shared by the board
  and the sidebar).
