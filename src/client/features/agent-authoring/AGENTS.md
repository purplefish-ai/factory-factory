# Agent-authoring feature: the chat proposal card

- Which cached reads a save invalidates belongs to
  `src/client/data/agent-query-cache.ts`.
- `src/backend/services/session/service/acp/agent-authoring.manual.integration.test.ts`
  evaluates the server authoring flow against live Codex; it runs only with
  `RUN_AGENT_AUTHORING_EVAL=1`.

## Decisions

- [Chat and card event edits are not merged](../../../../docs/decisions/2026-11-14-chat-and-card-event-edits-are-not-merged.md)
