# Architecture Notes

Deep context for subsystems whose current shape is hard to infer from the code
alone — the rationale, the constraints, and the mistakes already made and fixed.

`AGENTS.md` at the repo root carries the rules you need in every session. These
files carry what you need only when you are working in the subsystem; a guide
beside the code leaves the "why" to [decision records](../decisions/). Read the
one that matches your change before you touch it.

| File                                         | Covers                                                                               |
| -------------------------------------------- | ------------------------------------------------------------------------------------ |
| [Backend process guide][backend-guide]       | Recurring work, `jobRunner`, shutdown order and fatal errors (beside the code)       |
| [Pull request guide][pr-guide]               | PR monitoring, observations, event delivery, GitHub coordination (beside the code)   |
| [client-loading.md](./client-loading.md)     | Route chunks, diagrams, startup bundle, compression, query failures, live connection |
| [client-state.md](./client-state.md)         | State resets by identity, latest-value refs, debounced values, following log output  |
| [Chat feature guide][chat-feature-agents-md] | Chat client: frames, loading, reducer, transcript (beside the code)                  |

[backend-guide]: ../../src/backend/AGENTS.md
[pr-guide]: ../../src/backend/orchestration/pull-requests/AGENTS.md
[chat-feature-agents-md]: ../../src/client/features/chat/AGENTS.md

Keep these true. Change a note when ownership, an invariant, a public surface,
the map or a reason changes. Do not add a description of new behaviour; its
tests hold it.

The [documentation index](../README.md) distinguishes current guides from
proposals, design records, and historical implementation plans.
