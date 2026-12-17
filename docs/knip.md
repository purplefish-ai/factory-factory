# Unused code checks

`pnpm check:unused-code` compares two Knip analyses with the location
conventions in `scripts/check-unused-code.ts` and the reviewed inventory in
`scripts/unused-code-baseline.json`.

## Reading findings

- A production-files finding means no production entrypoint reaches the file. It
  may still be test support, a Storybook fixture or a build input; absence from
  the production graph alone does not justify deletion.
- An export-visibility finding means nothing outside the file uses the export.
  An unused re-export on a barrel does not mean its implementation is unused.
- The inventory is a signal inventory, not a list of confirmed dead code.

## Review test and story usage

Run `pnpm check:unused-code:usage` for a JSON list of candidate definitions and
the locations of their resolved test and story references. This optional report
exits successfully when it finds candidates. It leaves the reviewed inventory
untouched and runs separately from `pnpm check`.

The report scans the TypeScript project for exported functions in `src/`
(including arrow functions) and public methods of named classes in
`src/backend/services/`. It groups candidates as `test-only`, `story-only` or
`tests-and-stories`. Methods with no resolved references appear as
`unreferenced`. Knip already covers unused exports.

- TypeScript resolves aliases, barrel exports and typed receivers. Passing a
  callback and same-file references count as uses. Imports, re-exports and type
  annotations alone do not. Test helpers and story fixtures follow the file
  naming conventions below.
- The report describes direct references. A file outside tests and stories can
  hide an unused implementation even if that file is itself unreachable. A
  dynamic import can consume the default export. A call through a structural
  interface can hide the concrete receiver, so the report omits methods with the
  same name. Check dynamic lookups, external clients and framework hooks before
  deleting anything.

For a test-only finding, identify the production code responsible for the
behavior. Exercise that code and assert what a caller observes. For example,
send a real queue through the dispatcher with a fake provider instead of copying
its retry loop into a test. When a feature moves, move the useful assertions to
its current owner. Retire tests that only exercise a removed path and delete
helpers that served only those tests. Review story-only usage against the
intended component API and keep deliberate story fixtures with their stories.

## When a new candidate appears

Inspect runtime imports, dynamic launch paths, barrels and schema contracts. Add
a missing root, or delete the code. If it must stay and no convention explains
it, add its exact key with a disposition and reason in the same PR. The
conventions are `unusedCodeConventions` in `scripts/check-unused-code.ts`; name
a new test helper, harness or story fixture to match one of them. Do not stretch
a convention for a file that is not test support by nature. After a cleanup or
rebase, run `pnpm check:unused-code:update` and inspect its diff.

## Roots and dependencies

- In Knip 6, both entry and project globs in `knip.json` need a trailing `!` to
  count in production mode; with entries alone the production report can be
  empty. JSON has no comments, so the reason lives here. Keep the analyzer
  regression tests when upgrading Knip.
- Lazy routes are not roots, so removing their last import makes them
  candidates. Anything launched outside `import`, such as a `new URL()` worker,
  needs an explicit root.
- `@prisma/client` is imported only by generated code, and `@openai/codex` pins
  the runtime the Codex adapter resolves; both are ignored but stay production
  dependencies. `src/backend/lib/claude-cli-command.ts` resolves the ACP
  adapter's `package.json` with a string literal so Knip sees the dependency.
