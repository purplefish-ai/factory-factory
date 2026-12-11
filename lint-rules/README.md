# Lint and formatting guardrails

[Oxlint](https://oxc.rs/docs/guide/usage/linter.html) is the only JavaScript and
TypeScript linter
([decision](../docs/decisions/2026-12-05-retire-biome-for-oxlint.md)),
configured in `.oxlintrc.json`.
[Oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) formats and sorts
imports, configured in `.oxfmtrc.json`.

## Custom rules

`factory.mjs` is the `factory` plugin. Oxlint's plugin API is alpha: keep exact
tool pins and real-binary fixtures when upgrading it. The
[add-lint-rule recipe](../docs/recipes/add-lint-rule.md) adds a rule.

Helpers used by several rules are plain modules in `lib/`; a helper used by one
rule stays in that rule's file. Keep exceptions lists short and give every entry
a reason.

## Built-in rules

Oxlint's `correctness` category is on as errors, including its type-aware rules.
`built-in-rule-exceptions.test.ts` holds the reason for every built-in rule
turned off.

Production interfaces whose members are passed around as callbacks declare them
as function properties (`check: () => Promise<void>`), not methods, so
`unbound-method` can tell a detached callback from a method that needs `this`.
`restrict-template-expressions` allows `never` for exhaustive `switch` defaults.

`no-empty-object-type` allows an interface that only extends another, a named
handle type such as `SlashCommandPaletteHandle`. `prefer-optional-chain` treats
a `typeof navigator !== 'undefined'` guard as a nullish check, but `navigator?.`
throws where the global is undeclared, so the two hooks that guard browser
globals are excepted. `prefer-arrow-callback` allows named function expressions,
which name `memo` components, `no-labels` allows loop labels and
`react/jsx-no-useless-fragment` allows a fragment around one expression.

`react/exhaustive-deps` cannot be told that `useLatestRef`, `useStableCallback`
and `useMounted` return stable values, so their results are listed as
dependencies; listing them changes nothing.

`complexity` (cyclomatic, at most 30) and `max-depth` (at most 5) stand in for a
cognitive complexity rule, which Oxlint lacks, in `src/` outside tests, stories,
fixtures and test-support paths. Both limits are the highest values production
code under `src/` reaches today, so they stop growth past the current worst case
rather than forcing refactors; cyclomatic complexity counts every `case`, `?.`
and `??`, so a lower limit would flag flat reducers that read easily.

Never suppress a finding inline. Except a file from a built-in rule with a
configuration override, and from a factory rule in its
`rules/<rule-name>.exceptions.json`.

## Module mocks

Keep the implementation named by a co-located test real. Use a real dependency
when practical, a fake at its public boundary when needed, or an
observation-only spy.

## Promise ownership

Promise-returning work is awaited when its caller owns completion. Test mocks
retain their asynchronous API contracts instead of erasing them through generic
mock types. Storybook assertions are awaited as well.

Client event and subscription callbacks use `runInBackground` for detached work;
it reports an unexpected rejection as a contextual error toast. Explicit
user-triggered rechecks request rejection from the query API so failures reach
it. Query refreshes stay in the background so mutation pending state and later
UI actions keep their timing.
