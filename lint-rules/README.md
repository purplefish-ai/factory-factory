# Lint and formatting guardrails

[Oxlint](https://oxc.rs/docs/guide/usage/linter.html) runs the JavaScript and
TypeScript checks in `.oxlintrc.json`, including native type-aware floating and
misused promise checks through the pinned `oxlint-tsgolint` engine. The root
`options.typeAware` setting applies to the CLI and the Oxc editor extension. The
repository already uses the TypeScript 7 compiler via `@typescript/native` while
keeping the TypeScript 6 JavaScript API for tooling.

[Oxfmt](https://oxc.rs/docs/guide/usage/formatter.html) owns formatting and
import sorting. `.oxfmtrc.json` keeps two-space indentation, single quotes,
semicolons, ES5 trailing commas and a 100-column source width. Markdown wraps
prose at 80 columns and preserves fenced code. Generated Prisma files and the
pnpm lockfile are excluded. Both `@/` and `@prisma-gen/` are explicitly
classified as internal imports. Side effect imports keep their execution order;
formatting preserves unused imports for the linter to report.

`scripts/oxfmt-config.test.ts` runs the pinned formatter against source, CSS,
JSON and Markdown fixtures, including generated-file exclusions and fenced-code
preservation. To hide the import-only conversion from blame, run
`git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## Custom rules

`factory.mjs` is the `factory` plugin, which replaces the enabled Grit rules
with Oxlint's ESLint-compatible plugin API. That API remains alpha: keep exact
tool pins and real-binary fixtures when upgrading it.

Each rule has its own files in `rules/`:

- `<rule-name>.mjs` exports the rule. Its `meta.docs.description` says what it
  rejects; where the rule has a rationale beyond that or enforces a guide, a
  header comment gives the rationale and links the guide.
- `<rule-name>.test.ts` lists rejected and accepted fixtures for
  `describeRuleFixtures` (`testing/rule-fixtures.ts`), which lints each one as
  its own module with the real Oxlint binary and every factory rule enabled. A
  rejected fixture must report exactly one error, from its rule; an accepted
  fixture must report nothing. A fixture may name its path, and `files` enables
  the rule only for matching paths, as an override does. Checks of the rule's
  scoping in `.oxlintrc.json` sit beside them. A rule that reads the file system
  (`fileSystemRules` in the helper) is enabled only for its own fixtures, since
  other rules' fixtures mock modules that do not exist.
- `<rule-name>.exceptions.json`, only when files are excepted from the rule.

Helpers used by several rules are plain modules in `lib/`; a helper used by one
rule stays in that rule's file. `factory.mjs` imports every rule statically, in
alphabetical order, and exports the plugin object. `.oxlintrc.json` enables each
rule, sets its severity, scopes it to directories through `overrides` and turns
it off for tests or stories where they are exempt; `query-owner` also takes its
procedure groups there. `pnpm test` runs the rule tests, `pnpm typecheck` checks
them, and Knip reports a rule file that `factory.mjs` does not import.

### Exceptions

A rule that takes an `exceptions` option (`EXCEPTIONS_SCHEMA` in
`lib/exceptions.mjs`) reads its default from `rules/<rule-name>.exceptions.json`
when that file exists: a map from a repository-relative path to the reason that
file may keep the reported pattern. A rule without the file has no default
exceptions. An `exceptions` option in an Oxlint configuration replaces the
default; the project configuration does not set one. Keep the lists short and
give every entry a reason.

`exceptions.test.ts` covers every rule that takes the option and every
exceptions file. Each reason must be longer than 20 characters, each file must
belong to a rule that takes the option, and each listed path is linted with its
rule and `exceptions: {}`: the test fails once a path no longer reports, so a
stale exception is removed rather than kept. The Oxc editor extension's language
server loads the same plugin, exceptions included; restart it after editing a
rule or an exceptions file.

### Adding a rule

The [add-lint-rule recipe](../docs/recipes/add-lint-rule.md) adds the commands
and proofs for each step.

1. Create `rules/<rule-name>.mjs` with `meta.docs.description`, a header comment
   for any rationale and guide links, and `schema: EXCEPTIONS_SCHEMA` if files
   may be excepted.
2. Create `rules/<rule-name>.test.ts` calling `describeRuleFixtures` with
   rejected and accepted sources.
3. If files are excepted, create `rules/<rule-name>.exceptions.json` and import
   it in the rule with `with { type: 'json' }` as the default for
   `isExceptedFile`.
4. Add the rule's import and its entry to `factory.mjs`, alphabetically.
5. Enable it with one `"factory/<rule-name>": "error"` line in `.oxlintrc.json`,
   in the override that scopes it (add one if none matches), and add it to the
   test override if tests are exempt.

### Built-in rule options

Oxlint's built-in `no-restricted-imports` keeps `CardHeader`, `CardTitle`,
`CardDescription` and `CardAction` out of `src/client/features/settings/` and
the Codex accounts and Slack cards the settings page composes, so every settings
card uses `SettingsSection` from `src/client/components/settings-section.tsx`,
which also owns the section heading and the query loading and error states.
`StatCard` is the only exception, listed in a later override;
`no-restricted-imports.test.ts` fails if it stops needing it.

The same rule keeps route code from calling `useChatWebSocket`, through the
barrel or its module: a route renders the chat inside `ChatSessionProvider`, so
streamed events re-render the chat and not the layout
([client state](../docs/architecture/client-state.md)). Type imports stay
allowed.

`unicorn/filename-case` keeps every linted file name kebab-case (a component
`FooBar` lives in `foo-bar.tsx`), so a directory never mixes conventions.

### Correctness category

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

Files excepted from a built-in rule are listed with their reasons in
`built-in-rule-exceptions.test.ts`, which fails when an override names a file
without a reason or a listed file no longer reports the rule.

`react/exhaustive-deps` checks hook dependency arrays. It cannot be told that
`useLatestRef`, `useStableCallback` and `useMounted` return stable values, as
Biome could, so their results are listed as dependencies; listing them changes
nothing, because their identity never changes. Files whose hooks the rule cannot
describe without a behaviour change are excepted. They call a stable member such
as `query.refetch` while the rule asks for the whole object, read a
`ref.current` path on purpose, or spread caller-provided dependencies. The
override covers the whole file, so a new hook added to an excepted file is not
checked either; hooks in every other file, including new ones, are.

### Rules carried over from Biome

These Oxlint rules replace Biome rules the repository relied on. Rules from
Biome's recommended preset that Oxlint also has are enabled under their Oxlint
names, such as `no-fallthrough`, `radix`, `jsx-a11y/anchor-ambiguous-text` and
`typescript/ban-ts-comment`.

| Biome                                     | Oxlint                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------- |
| `useAwait`                                | `typescript/require-await`                                                   |
| `noEmptyBlockStatements`                  | `no-empty`, `no-empty-function`, `no-empty-static-block`                     |
| `noConfusingVoidType`                     | `typescript/no-invalid-void-type`                                            |
| `noBannedTypes`                           | `no-wrapper-object-types`, `no-unsafe-function-type`, `no-empty-object-type` |
| `noAccumulatingSpread`                    | `oxc/no-accumulating-spread`                                                 |
| `useOptionalChain`                        | `typescript/prefer-optional-chain`                                           |
| `useHookAtTopLevel`                       | `react/rules-of-hooks`                                                       |
| `noAssignInExpressions`                   | `no-cond-assign` (`always`), `no-return-assign` (`except-parens`)            |
| `noFloatingPromises`, `noMisusedPromises` | `typescript/no-floating-promises`, `typescript/no-misused-promises`          |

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

Some recommended Biome rules are not carried over. `no-redeclare` and
`no-inner-declarations` flag a constant and type that share a name and functions
declared in blocks, which TypeScript and ES modules allow; `tsc` rejects real
redeclarations. `typescript/consistent-type-exports` and
`unicorn/new-for-builtins` are style rules for patterns Biome did not report.

Oxlint has no cognitive complexity rule, so `complexity` (cyclomatic, at most 30
per function) and `max-depth` (at most 5 nested blocks) stand in for Biome's
`noExcessiveCognitiveComplexity` in `src/`, except tests, stories, fixtures and
test-support paths. Both limits are the highest values production code under
`src/` reaches today, so they stop a function from growing past the current
worst case rather than forcing refactors. Cyclomatic complexity counts every
`case`, `?.` and `??`, so a lower limit would flag flat reducers that read
easily.

Three Biome rules have no replacement. `noImplicitAnyLet` is stricter than the
compiler: `noImplicitAny` permits evolving declarations such as
`let value; value = 1`, which Biome flags even though control flow types them,
so this drops a lint check rather than one `tsc` repeats.
`useSimplifiedLogicExpression` only rewrites boolean expressions into an
equivalent form, so dropping it loses no correctness check.
`useConsistentArrayType` only chooses between `T[]` and `Array<T>`; Oxlint's
`typescript/array-type` would rewrite 330 existing types for a style choice, so
it is not enabled.

`typescript/no-dynamic-delete`, the counterpart of `noDelete`, stays off. Its
findings delete computed keys from environment, header and state dictionaries,
which Biome did not report; removing the key is the intended operation there,
and `delete` on a dictionary is not the slow property-shape change `noDelete`
was meant to catch.

## Module mocks

Keep the implementation named by a co-located test real. The subject rule
recognizes `.test` and `.integration.test` filenames, including tests of an
`index` module. Use a real dependency when practical, a fake at its public
boundary when needed, or an observation-only spy. The subject, capsule boundary
and unresolved target rules check both string and typed Vitest mocks.

To migrate one-argument mocks of repository modules, preview an explicit batch:

```sh
pnpm exec tsx scripts/codemods/typed-vitest-mocks.ts path/to/subject.test.ts
```

Rerun with `--write` to apply the listed changes, then run typecheck, the
affected tests and `pnpm check`. Review any unused-code inventory changes
introduced by the new module reference. The codemod leaves custom factories,
package mocks and unresolved targets for manual review. It also respects the
TypeScript configuration for explicit TypeScript file extensions. Vite-only
`/src/` paths need a TypeScript-resolvable alias or relative path before
conversion.

## Linting without Biome

Oxlint is the only JavaScript and TypeScript linter
([decision](../docs/decisions/2026-12-05-retire-biome-for-oxlint.md)).
`pnpm lint` runs it with `--deny-warnings`, so a warning fails CI instead of
accumulating. The pre-commit hook runs `oxlint --fix` and Oxfmt on staged
sources and only Oxfmt on JSON, CSS, Markdown, YAML and HTML.

Three checks were lost with Biome:

- CSS lint. No file under `src/` is linted for unknown or duplicate properties,
  units or selectors; Oxfmt still fails on CSS it cannot parse, and Tailwind
  generates most styles.
- JSON lint, such as duplicate object keys. Oxfmt still rejects invalid JSON,
  and Zod schemas validate the JSON the application reads.
- Unused imports named with a leading underscore, and `dangerouslySetInnerHTML`
  passed to `React.createElement` in `.ts` files. `no-unused-vars` ignores
  underscore names, as it does for variables, and `react/no-danger` checks JSX
  and `.js` files.

`src/backend/testing/lint-migration-parity.test.ts` keeps the checks that Biome
used to own, such as empty function bodies and `createElement` in JavaScript,
enforced by Oxlint.

`scripts/check-lint-suppressions.mjs` prohibits inline Oxlint, ESLint, Oxfmt and
Prettier suppressions outside generated Prisma code. It reads actual
JavaScript/TypeScript comments so strings containing example directives remain
valid. CSS escapes and quoted strings, HTML attributes, YAML quoted and block
scalars, and Markdown code examples are handled separately. The policy also
checks HTML, YAML and Markdown in documentation and configuration directories.
Use configuration overrides for approved file-specific exceptions.

Follow [verification](../CONTRIBUTING.md#verification) before submitting
changes. Use `pnpm lint` for just the lint guardrails, `pnpm check:format` to
check formatting and `pnpm format` to apply formatting. The pre-commit hook uses
the same tools on staged source files.

## Promise ownership

Promise-returning work is awaited when its caller owns completion. Test mocks
retain their asynchronous API contracts instead of erasing them through generic
mock types. Storybook assertions are awaited as well.

Synchronous process, timer and WebSocket callbacks start explicitly detached
operations with error handling; resource-monitoring overlap protection is
preserved. Server signal cleanup reports failure and exits unsuccessfully, and
run-script cleanup falls back to its synchronous cleanup when needed.

Client event and subscription callbacks use `runInBackground` for detached work.
It catches unexpected rejection and reports a contextual error toast, by default
"Couldn't refresh data." for cache refreshes; repeated failures for the same
action update one toast. Explicit user-triggered rechecks request rejection from
the query API so failures reach this boundary. Existing handlers keep their own
error handling. Query refreshes remain in the background so mutation pending
state and subsequent UI actions keep their previous timing.

Staged formatter commands permit batches containing only ignored files, such as
`pnpm-lock.yaml`. Supported files still format normally, and parse errors still
block commits.
