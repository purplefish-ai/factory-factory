ALTER TABLE "AgentSession" ADD COLUMN "attentionDismissal" JSONB;

-- A stored handoff must have a stable identity for Mark done and Undo.
-- Preserve existing turn IDs and leave sessions with no action alone.
UPDATE "AgentSession" SET "actionTurnId" = lower(hex(randomblob(16)))
WHERE ("actionTurnId" IS NULL OR "actionTurnId" = '')
  AND "inferredAction" IS NOT NULL AND json_type("inferredAction") = 'object';
