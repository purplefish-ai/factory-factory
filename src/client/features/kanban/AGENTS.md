# Kanban feature

- Board modules keep chat, subagents and session-controls out of their runtime
  imports. No check enforces this: `pnpm check:client-chunks` only rejects
  Markdown packages in the board and budgets the bytes it adds beyond startup
  ([client loading](../../../../docs/architecture/client-loading.md)).
- Images dropped before draft storage loads wait in an in-memory queue
  (`workspace-creation-drop-queue.ts`), so a refresh before the drain loses
  them.
