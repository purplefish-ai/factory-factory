-- When the board last saw the workspace move into Done. Existing rows stay
-- unknown, and the board falls back to their latest message.
ALTER TABLE "Workspace" ADD COLUMN "doneAt" DATETIME;
