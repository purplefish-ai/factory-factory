-- SQLite cannot index an order across tables. Keep just the two join keys
-- needed to seek the project's retained evaluations in event order.
ALTER TABLE "AgentEvaluation" ADD COLUMN "historyProjectId" TEXT;
ALTER TABLE "AgentEvaluation" ADD COLUMN "historyObservedAt" DATETIME;

UPDATE AgentEvaluation
SET historyProjectId = (SELECT projectId FROM AgentDefinition WHERE id = AgentEvaluation.agentDefinitionId),
    historyObservedAt = (SELECT observedAt FROM AgentEvent WHERE id = AgentEvaluation.eventId);

CREATE INDEX "AgentEvaluation_projectHistory_idx"
ON "AgentEvaluation"("historyProjectId", "historyObservedAt", "eventId", "createdAt", "id");

-- Keep direct SQL and Prisma writes in the same transaction as their keys.
CREATE TRIGGER AgentEvaluation_history_insert AFTER INSERT ON AgentEvaluation
BEGIN
  UPDATE AgentEvaluation
  SET historyProjectId = (SELECT projectId FROM AgentDefinition WHERE id = NEW.agentDefinitionId),
      historyObservedAt = (SELECT observedAt FROM AgentEvent WHERE id = NEW.eventId)
  WHERE id = NEW.id;
END;

CREATE TRIGGER AgentEvaluation_history_reassign AFTER UPDATE OF eventId, agentDefinitionId ON AgentEvaluation
WHEN OLD.eventId IS NOT NEW.eventId OR OLD.agentDefinitionId IS NOT NEW.agentDefinitionId
BEGIN
  UPDATE AgentEvaluation
  SET historyProjectId = (SELECT projectId FROM AgentDefinition WHERE id = NEW.agentDefinitionId),
      historyObservedAt = (SELECT observedAt FROM AgentEvent WHERE id = NEW.eventId)
  WHERE id = NEW.id;
END;

CREATE TRIGGER AgentDefinition_history_move AFTER UPDATE OF projectId ON AgentDefinition
WHEN OLD.projectId IS NOT NEW.projectId
BEGIN
  UPDATE AgentEvaluation SET historyProjectId = NEW.projectId WHERE agentDefinitionId = NEW.id;
END;

CREATE TRIGGER AgentEvent_history_time AFTER UPDATE OF observedAt ON AgentEvent
WHEN OLD.observedAt IS NOT NEW.observedAt
BEGIN
  UPDATE AgentEvaluation SET historyObservedAt = NEW.observedAt WHERE eventId = NEW.id;
END;
