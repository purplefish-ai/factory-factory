# ACP module

See the [capsule](../../AGENTS.md) and [steering guide](../dispatch/AGENTS.md).
Bare paths are module-local. Paths starting with `src/` are repo-relative.

## Owns, and does not own

The module owns adapter processes, their protocol, and provider discovery.

- Which model, access and planning a session should have, live edits and their
  persistence: `../config/`. The module applies only the startup model it is
  given.
- The model catalog caches and when they refresh: `../providers/`.
- When a runtime starts or stops: `../lifecycle/`.
- The update gate that admits ACP work,
  `src/backend/services/application-update-admission.service.ts`. The module
  imports no application code beyond a short allowlist
  (`acp-no-external-imports`, `pnpm deps:check`), so the application graph
  passes `applicationUpdateAdmission` to `configureAdmission` before startup
  (`src/backend/app-context.ts`); until then all work is admitted.
- Which permission requests are answered automatically, and the queue of
  requests shown to the user: `../events/session.permission.service.ts`.
- The MCP server that child workspace tools run in:
  `src/backend/mcp/workspace-mcp-server.ts`. The module only builds its spawn
  configuration (`child-workspace-mcp-server.ts`).
- The `ff claude` and `ff codex` commands and the provider health checks:
  `src/cli/`, `src/backend/orchestration/cli-health.service.ts`, and the bundled
  command resolution in `src/backend/lib/`.

## Public surface

`index.ts` exports `AcpRuntimeManager` and its singleton `acpRuntimeManager`,
`AcpProcessHandle`, the permission bridge, the runtime event types, and the
loaders `fetchClaudeModelCatalogFromAcp`, `fetchCodexModelCatalogFromAppServer`
and `fetchSessionLaunchOptionsFromAcp`.

## Invariants

- A session runtime's adapter is spawned only after its working directory is
  confirmed to exist and to be a directory.
  `acp-runtime-manager.working-dir.test.ts`, `acp-working-directory.test.ts`.
- A saved Claude profile scopes startup. Before accepting prompts, require the
  adapter's subscription email to match and recheck the saved identity with the
  native CLI in the same worktree. `acp-client-factory.claude-accounts.test.ts`,
  `fake-claude-scenarios.integration.test.ts`.
- If a model is requested, active startup fails when the provider cannot confirm
  it or when it is neither advertised nor current. Claude family aliases need
  one advertised match. Codex's `default` uses its native model. Codex passes
  non-`default` models into active and browse-only resumes. Browse-only runtimes
  send no post-load configuration requests. `acp-model-selection.test.ts`,
  `acp-runtime-manager.model-selection.test.ts`,
  `upstream-codex.integration.test.ts`.
- The startup model configuration runs under the session creation deadline
  (`ACP_SESSION_CREATION_TIMEOUT_MS`), not the handshake's.
  `acp-client-factory.startup-deadlines.test.ts`,
  `acp-runtime-manager.model-selection.test.ts`.
- A runtime sends no prompt until its configuration readiness opens, however
  long setup takes, and a failed setup rejects its prompts for good.
  `acp-runtime-manager.readiness.test.ts`.
- Each actual ACP incarnation can carry one workspace MCP grant. A linked browse
  runtime keeps its grant dormant through promotion until the installed handle
  is prompt-ready. Stop, exit, and replacement revoke access. Filter provider
  output before processing or logging. `acp-workspace-mcp-grant.test.ts`,
  `acp-client-factory.test.ts`.
- A prompt or a background task other than a shell keeps a session working, but
  only the prompt holds its prompt slot; a browse-only runtime is never working.
  `acp-runtime-supervisor.status.test.ts`.
- Elicitation requires explicit acceptance and valid form answers. Inverted
  bounds or unsupported patterns cancel a form before it is shown. Stopping the
  session cancels pending elicitation (`acp-elicitation.ts`,
  `acp-elicitation.test.ts`).
- The model catalog loaders and the launch options probe never start a turn:
  Claude's loader opens a session with no tools and closes it, Codex's only
  lists models from the app server, and the probe rejects permission and
  elicitation requests. `claude-model-catalog-loader.test.ts`,
  `codex-model-catalog-loader.test.ts`, `session-launch-options-probe.test.ts`.
- Launch discovery uses `session/options` when advertised and sufficient for the
  requested model. Missing or invalid options, model switches, and uncached
  sweeps use a disposable session within the same creation budget. Report a
  usable query result before opening a session for a background sweep.
- The adapter runs `CLAUDE_CODE_EXECUTABLE` when set; the direct SDK queries
  (plan usage, `../inference/`) run it only in the dev sandbox, because the SDK
  and its bundled CLI are a version-locked pair a user's own CLI could break.
  `../inference/disposable-inference.test.ts`, `scripts/sandbox/env.test.ts`,
  `claude-plan-usage-loader.test.ts`,
  `fake-claude-scenarios.integration.test.ts`.
- A catalog loader or the probe reports its child drained only on the child's
  `close` (its pipes closed), the probe also only after its ACP connection
  closes, whatever happened to the caller.
  `claude-model-catalog-loader.test.ts`, `codex-model-catalog-loader.test.ts`,
  `session-launch-options-probe.test.ts`,
  `../config/launch-options/session-launch-options-drain.test.ts`.

## Map

- `acp-connection.ts`: registers handlers and wraps requests via the SDK's
  `/unstable` entrypoint for elicitation and native subagents.
- `acp-sdk-values.ts` and `src/shared/acp-protocol/sdk-types.ts`: the only files
  that import the SDK, the first for runtime values and the second for types (no
  runtime, so the browser can load it). Re-export a name there, by name, when
  code needs it. `sdk-entrypoints-have-two-import-sites` in
  `.dependency-cruiser.cjs` (`pnpm deps:check`) rejects any other import, tests
  included. Tests that mock the SDK package still reach the code through
  `acp-sdk-values.ts`.
- `acp-runtime-spawn.ts`: the adapter command (the package entrypoint run with
  the host Node), working directory validation, deadlines and catalog process
  termination.
- `acp-client-factory.ts`: spawn, handshake, session creation, load or resume,
  and the startup model (`acp-model-selection.ts`).
- `acp-runtime-manager.ts`, `acp-runtime-supervisor.ts`: the runtime per
  session, its creation, prompts and stops; `acp-prompt-readiness.ts`, its
  configuration readiness; `acp-adapter-*.ts`, a stop and the adapter group.
- `acp-workspace-mcp-grant.ts`: environment injection at the supervisor's
  process-creation boundary. `acp-mcp-output.ts`: credential redaction.
- `acp-session-config-options.ts`: normalizes the provider's configuration
  options, deriving them from the older model and mode fields when absent.
- `acp-runtime-errors.ts`: runtime errors and lossless resume error wrapping.
- `claude-model-catalog-loader.ts`, `codex-model-catalog-loader.ts`,
  `session-launch-options-probe.ts`, `claude-plan-usage-loader.ts`,
  `codex-plan-usage-loader.ts`: disposable discovery processes.

## Decisions

- [ACP session creation has its own deadline](../../../../../../docs/decisions/2026-11-13-acp-session-creation-has-its-own-deadline.md)
