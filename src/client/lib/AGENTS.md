# Client library

Utilities that several features share: formatting, browser storage and typed
browser events, keyboard shortcuts, image and paste handling, and pure
presentation and domain helpers such as `status-tones.ts`,
`pr-status-presentation.ts`, `workspace-archive.ts` and `workspace-summary.ts`.
A module here takes its inputs as arguments and, tests aside, imports only
packages, `src/shared/`, `src/lib/` and other modules here: no tRPC client or
query cache, test helper, design-system or app component, hook, layout or
feature (`client-lib-imports-no-app-layers` in `.dependency-cruiser.cjs`).

Two modules have a side effect beyond their return value, through `sonner`:
`background-task.ts` reports a failed fire-and-forget task with a toast, and
`chunk-load-recovery.ts` offers a reload when a lazy chunk fails to load. Both
stay here because they need nothing from the app, and the data layer reports its
own background failures through `background-task.ts`.

Code that reads or writes a cached tRPC resource belongs in the
[data layer](../data/AGENTS.md). Test and Storybook helpers that tests or
stories in other directories use belong in `src/client/testing/`; a helper only
the tests beside it use, such as `image-header.test-helpers.ts`, stays with
them. The [features guide](../features/AGENTS.md) says where everything else
goes.
