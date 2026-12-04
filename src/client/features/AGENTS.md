# Client Features

Each feature owns its components, hooks, and helpers.

## Public API

Cross-feature imports use the feature's top-level `index.ts`; nested sub-barrels
stay private. The same holds for `src/client/components/`, `hooks/`, `layouts/`
and root modules such as `src/client/root.tsx`; their few path imports, all lazy
split points such as the sidebar's, are listed in `clientShellDeepImports` in
`.dependency-cruiser.cjs`. Routes are composition code and may import feature
internals directly. Only routes, root modules and layouts import `layouts/`.
`src/client/lib/` imports no data, testing, features, components, hooks, layouts
or design system; `src/client/data/` imports no features, components, hooks or
layouts; `src/components/ui/` imports no app components, hooks, layouts,
features or data; and only tests, stories, fixtures, test support and
`.storybook/` import `src/client/testing/`. `pnpm deps:check` enforces all of
this for static and dynamic imports. Exempt: tests and stories in those shell
directories may import feature internals; tests, stories and story fixtures in
features, components and hooks may compose layouts; design-system stories may
use app components and layouts. Nothing else is.

Add a barrel when another feature needs it, not before. Widen it only for an
intentional public capability, not to expose an internal helper to one caller. A
barrel exports each name; `factory/no-barrel-export-star` rejects `export *` in
a feature's `index.ts`.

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

`src/client/layouts/app-shell/` holds the frame around every route: the sidebar,
the app and project headers, the root banners, `AppLayout`, the logo and theme
toggle, and the helpers only they use (sidebar grouping, shortcuts, resize and
default-open state). It composes features as routes do, but it ships in the main
chunk, so it still imports them through their barrels. A module a feature also
needs is shared, not shell: `src/client/components/app-header-context.tsx` and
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
  `src/client/testing/`; one that backend tests also use → `src/test-utils/`.
- Shared component → `src/client/components/`. Preserve lazy split points;
  routing `src/client/components/terminal-instance.tsx` through a barrel would
  pull the feature into the lazy chunk.
- A cohesive group with multiple feature consumers and no knowledge of them →
  its own feature, as with `composer` and `project-issues` (shared by the board
  and the sidebar).

`src/components/` is reserved for shadcn/ui. Follow the shared
[UI verification requirements](../../../CONTRIBUTING.md#verification).
