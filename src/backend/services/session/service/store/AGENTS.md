# Session store module

The table in `session-runtime-combinations.ts` is evidence for a runtime
redesign decision, not a rule: runtime writes are counted and logged, never
rejected or changed.

Queue cleanup and queue-length reads never create or activate a store, so
post-stop cleanup cannot revive a permanently deleted transient ratchet session.
`session-domain.cleanup.test.ts`.

## Decisions

- [Idle session stores outlive their last viewer](../../../../../../docs/decisions/2026-11-23-idle-session-stores-outlive-their-last-viewer.md)
