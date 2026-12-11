# Architecture Notes

Context that crosses subsystems or is hard to infer from the code alone.
Subsystem ownership and invariants live in the `AGENTS.md` beside the code, and
reasons in [decision records](../decisions/).

| File                                                       | Covers                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [client-copy.md](./client-copy.md)                         | UI writing                                                                           |
| [client-loading.md](./client-loading.md)                   | Route chunks, diagrams, startup bundle, compression, query failures, live connection |
| [client-state.md](./client-state.md)                       | State resets by identity, latest-value refs, debounced values, following log output  |
| [search.md](./search.md)                                   | Metadata query bounds, Unicode matching, search navigation                           |
| [agent-friendly-codebase.md](./agent-friendly-codebase.md) | Where a rule, fact or tool for agents belongs                                        |
| [agent-guidance.md](./agent-guidance.md)                   | Maintaining the instruction files and skills                                         |

The [documentation index](../README.md) distinguishes current guides from
proposals, design records, and historical implementation plans.
