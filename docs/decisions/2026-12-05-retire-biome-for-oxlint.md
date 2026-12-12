# Oxlint is the only JavaScript and TypeScript linter

Decided on 2026-12-05; the rules are described in the
[lint guardrails](https://github.com/purplefish-ai/factory-factory/blob/083d1c4a073fe5f1b088e746cbcad0a3e3655c61/lint-rules/README.md).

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
suppression checker. Oxlint covers what the repository relied on: its
`correctness` category is on, and each Biome rule has an Oxlint counterpart or a
recorded reason to drop it, listed in the lint guardrails.
`react/exhaustive-deps` replaces `useExhaustiveDependencies`, with files it
cannot describe without a behaviour change excepted.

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
