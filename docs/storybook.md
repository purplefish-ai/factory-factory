# Storybook

Storybook is the review surface for UI changes: every changed component state
should have a story a reviewer can open without a backend.

## Where stories live

Co-locate `name.stories.tsx` with its component. Split a story file that keeps
growing into `name.<group>.stories.tsx` files by scenario, so parallel changes
touch different files; each repeats the same literal `title` and spreads the
shared meta. Keep a story that spreads another in its base's file.

## Titles

The first title segment is one of these groups:

| Group         | Covers                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `Foundations` | Design tokens and palettes, such as colors and status colors.                                                      |
| `UI`          | shadcn/ui primitives in `src/components/ui/`.                                                                      |
| `Shared`      | App components no single area owns (in `src/client/components/` or the app shell), plus cross-feature fixtures.    |
| `Navigation`  | Sidebar, app and project headers, search, and project/workspace switchers.                                         |
| `Board`       | The Kanban board, columns, cards, and launch forms.                                                                |
| `Workspace`   | Workspace detail: header controls, panels, files, diffs, terminal, dialogs, overlays, inbox, and child workspaces. |
| `Chat`        | Transcript, composer, prompts, tool renderers, session tabs, usage, and subagents.                                 |
| `Automations` | The Automations dashboard and event-triggered automations.                                                         |
| `Reviews`     | PR review dashboard, PR panels, and CI status.                                                                     |
| `Projects`    | Project creation and project configuration forms.                                                                  |
| `Settings`    | Admin settings sections and integrations such as Slack, Codex accounts, and voice.                                 |

Choose the group by where the user sees the component, not its source folder.
Add a sub-group only when a group gains several closely related components, as
`Chat` has. The leaf is the PascalCase component name; export names are the
state shown. There is no `Pages` group: a full page belongs to its domain with a
`Page` suffix, and phone layout is a story state, not a group. Story IDs derive
from titles and export names, and Playwright specs link them; search for the old
ID before renaming.

## States to cover

- **Loading, empty and error**, plus a realistic populated state, for
  data-driven components; long names and overflow when the layout can break.
- **Light and dark** with `globals: { theme: 'dark' }` or a `colorScheme`, when
  the theme is the point of the story.
- **Phone** at about 390px for layout-heavy components, through
  `globals: { viewport: { value: 'phone', isRotated: false } }`. Storybook
  ignores `parameters.viewport.value`.
- **Interaction**: open or submitted states through a play function.

## Mocking data

Stories never talk to a live backend. `StoryTrpcProvider`
(`src/client/testing/storybook-trpc.tsx`) answers each tRPC procedure from
`parameters.trpc.handlers`, and an unhandled request stays pending. Story
parameters merge with the meta's, so spread shared handlers when a story
overrides one. Older stories build their own `QueryClient` or `trpc.Provider`;
move them to this helper when you touch them.

Prefer presentational components with props. Mocks return fixed data and must
not depend on the current time unless the story pins it. Use the app's providers
rather than raw library equivalents, such as the app `Toaster` rather than
`sonner`. A story that renders its own `Toaster` sets
`parameters: { toaster: false }`.

## Story tests

`pnpm test:storybook` runs every story's play function in headless Chromium;
install it once with `pnpm exec playwright install chromium`. Query by role and
accessible name, reset `fn()` mocks, and keep play functions deterministic. Wait
for asynchronous UI with `findBy*` or `waitFor`. Tag a story that cannot pass
yet `test-skip`, with a comment linking the tracking issue; never skip one to
hide a failing assertion.
