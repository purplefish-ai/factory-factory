# Kanban feature

- Board modules keep chat, subagents and session-controls out of their runtime
  imports. `pnpm check:client-chunks` catches only the Markdown renderer and the
  chunk size
  ([client loading](../../../../docs/architecture/client-loading.md)).
- Images dropped before draft storage loads wait in an in-memory queue
  (`workspace-creation-drop-queue.ts`), so a refresh before the drain loses
  them.
