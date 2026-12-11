# Oxlint is the only JavaScript and TypeScript linter

Decided on 2026-12-05; the rules are described in the
[lint guardrails](../../lint-rules/README.md).

## Context

After the
[Oxc migration](https://github.com/purplefish-ai/factory-factory/blob/8d99ed0ca379e73f6df92e1f05cbcfbb721f8362/lint-rules/MIGRATION.md),
two linters checked the same files. Oxlint ran the type-aware promise rules and
the factory rules. Biome ran its recommended preset and the rules whose Oxlint
versions behaved differently, and it was the only CSS and JSON linter. Oxlint's
`correctness` category was off, so Biome's preset was the repository's only
general correctness check. Keeping both meant two configurations to keep
consistent and two sets of suppression rules, and a rule could be added to the
wrong linter.

## Decision

Biome is removed: the dependency, its configuration file, its steps in
`pnpm lint`, `pnpm lint:fix` and the pre-commit hook, and its directives in the
suppression checker. Oxlint covers what the repository relied on:

- The `correctness` category is on, with a recorded reason for each rule left
  off, such as the React Compiler rules.
- Each explicit Biome rule has an Oxlint counterpart or a recorded reason to
  drop it. `noImplicitAnyLet` is dropped on purpose: `tsc` permits the evolving
  declarations it rejected. `useSimplifiedLogicExpression` is an equivalence
  rewrite, and `noDelete` would flag deliberate dictionary deletes. Cognitive
  complexity becomes cyclomatic `complexity` and `max-depth` at today's maximum
  in `src/`.
- Rules from Biome's recommended preset that Oxlint also has are enabled under
  their Oxlint names.
- `react/exhaustive-deps` replaces `useExhaustiveDependencies`. It cannot be
  told that `useLatestRef`, `useStableCallback` and `useMounted` return stable
  values, so their results are listed as dependencies. Eleven files whose hooks
  the rule cannot describe without a behaviour change are excepted, each with
  its reason in `lint-rules/built-in-rule-exceptions.test.ts`.

## Consequences

- CSS is no longer linted. Biome ran 25 CSS rules over nine files; Oxlint has
  none, and every alternative was a new dependency cluster such as Stylelint.
  Oxfmt still fails on CSS it cannot parse.
- JSON is no longer linted, so a duplicate object key passes. Oxfmt still
  rejects invalid JSON.
- Unused imports named with a leading underscore, and `dangerouslySetInnerHTML`
  through `React.createElement` in `.ts` files, are no longer reported.
- The excepted files skip `exhaustive-deps` entirely, so a new hook in one of
  them is not checked until its exception is removed.
- `pnpm lint` and the pre-commit hook run one linter. Measured on a loaded
  machine, `pnpm lint` took 19 to 21 seconds afterwards. Before, Oxlint took 20
  to 22 seconds and Biome two more. Linting five staged files took 1.3 seconds
  with Oxlint alone, against 1.3 seconds plus 0.1 for Biome before.
