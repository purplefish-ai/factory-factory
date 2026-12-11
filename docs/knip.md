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
