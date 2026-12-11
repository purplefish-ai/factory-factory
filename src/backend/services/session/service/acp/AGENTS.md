# ACP module

- Which model, access and planning a session has belongs to `../config/`; this
  module applies only the startup model it is given.
- Until `configureAdmission` runs, all work is admitted.
- The direct SDK queries (plan usage, `../inference/`) run
  `CLAUDE_CODE_EXECUTABLE` only in the dev sandbox, because the SDK and its
  bundled CLI are a version-locked pair that a user's own CLI could break.

## Decisions

- [ACP session creation has its own deadline](../../../../../../docs/decisions/2026-11-13-acp-session-creation-has-its-own-deadline.md)
