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
These rules in it are off:

- `jsx-a11y/prefer-tag-over-role`: it asks for `<output>` in place of
  `role="status"`, but `<output>` is for form results and `StatusCallout` sets
  the role.
- `typescript/no-meaningless-void-operator`: it flags `void` before calls typed
  `void`, such as synchronous `act` and `refetch`, which the repository writes
  to mark a result as deliberately ignored.
- The React Compiler rules (`react/refs`, `globals`, `immutability`, `purity`,
  `set-state-in-effect`, `set-state-in-render`, `static-components`, `use-memo`,
  `void-use-memo`, `incompatible-library`, `preserve-manual-memoization`,
  `error-boundaries`): the application does not use the React Compiler, and
  `factory/no-render-ref-write` and `factory/no-state-sync-effect` cover the
  render rules it relies on.
- `typescript/no-base-to-string`: its findings stringify untyped provider
  payloads on purpose, as the last resort after `JSON.stringify` fails, and
  fetch inputs in tests. `restrict-template-expressions` still checks template
  literals.
- `typescript/no-misused-spread`: spreading a string counts code points, as JSON
  Schema lengths do, and tests spread service objects into partial doubles.
- `unicorn/no-useless-spread`: copies such as
  `for (const key of [...map.keys()])` snapshot collections that the loop
  changes.

`typescript/unbound-method`, `typescript/await-thenable` and
`typescript/require-array-sort-compare` are off in tests, stories, e2e specs,
test support and the fixture and story modules under `src/client/`. Tests pass
`vi.fn` members to `expect`, await synchronous `act` calls, which React types as
returning `void` but which return a thenable, and sort ids only to compare them
as sets. Production interfaces whose members are passed around as callbacks
declare them as function properties (`check: () => Promise<void>`), not methods,
so `unbound-method` can tell a detached callback from a method that needs
`this`. `restrict-template-expressions` allows `never` for exhaustive `switch`
defaults. JavaScript files skip `restrict-template-expressions`,
`no-unsafe-unary-minus` and `require-array-sort-compare`, whose findings there
come from inferred literal types such as a field initialised to `null`.

`require-await`, `no-invalid-void-type` and `rules-of-hooks` are off where
`unbound-method` is. Async `vi.fn` mocks keep the asynchronous contract of what
they replace (see [promise ownership](#promise-ownership)), deferred test
helpers take `void` as a call type argument, and test render callbacks call
hooks. `no-empty-object-type` allows an interface that only extends another, a
named handle type such as `SlashCommandPaletteHandle`. `prefer-optional-chain`
treats a `typeof navigator !== 'undefined'` guard as a nullish check, but
`navigator?.` throws where the global is undeclared, so the two hooks that guard
browser globals are excepted. `prefer-arrow-callback` allows named function
expressions, which name `memo` components, `no-labels` allows loop labels and
`react/jsx-no-useless-fragment` allows a fragment around one expression.
`no-template-curly-in-string` is off for tests under `lint-rules/` and
`scripts/`, whose fixtures quote source code and GitHub Actions expressions
containing `${...}`, and `no-script-url` is off in tests, which check that
`javascript:` links are refused.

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
