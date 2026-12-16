-- AlterTable
ALTER TABLE "AgentEvent" ADD COLUMN "slackReceiptOrder" INTEGER;

-- CreateTable
CREATE TABLE "AgentBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentDefinitionId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "definitionRevision" INTEGER NOT NULL,
    "triggerRevision" INTEGER NOT NULL,
    "activationGeneration" INTEGER NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "policy" JSONB NOT NULL,
    "partition" TEXT NOT NULL,
    "openingEventId" TEXT NOT NULL,
    "firstReceivedAt" DATETIME NOT NULL,
    "lastReceivedAt" DATETIME NOT NULL,
    "readyAt" DATETIME NOT NULL,
    "maximumAt" DATETIME NOT NULL,
    "memberCount" INTEGER NOT NULL,
    "characterCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COLLECTING',
    "closedAt" DATETIME,
    "closeReason" TEXT,
    "leaseExpiresAt" DATETIME,
    "leaseGeneration" INTEGER NOT NULL DEFAULT 0,
    "evaluationId" TEXT,
    CONSTRAINT "AgentBatch_agentDefinitionId_fkey" FOREIGN KEY ("agentDefinitionId") REFERENCES "AgentDefinition" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentBatch_triggerId_agentDefinitionId_fkey" FOREIGN KEY ("triggerId", "agentDefinitionId") REFERENCES "AgentTrigger" ("id", "agentDefinitionId") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "AgentBatch_openingEventId_connectionId_fkey" FOREIGN KEY ("openingEventId", "connectionId") REFERENCES "AgentEvent" ("id", "connectionId") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "AgentBatch_evaluationId_agentDefinitionId_openingEventId_triggerId_fkey" FOREIGN KEY ("evaluationId", "agentDefinitionId", "openingEventId", "triggerId") REFERENCES "AgentEvaluation" ("id", "agentDefinitionId", "eventId", "triggerId") ON DELETE CASCADE ON UPDATE NO ACTION
);

-- CreateTable
CREATE TABLE "AgentBatchEvent" (
    "batchId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "role" TEXT NOT NULL,
    "historyProjectId" TEXT,
    "historyObservedAt" DATETIME,
    "historyReceivedAt" DATETIME,

    PRIMARY KEY ("batchId", "position"),
    CONSTRAINT "AgentBatchEvent_batchId_triggerId_connectionId_fkey" FOREIGN KEY ("batchId", "triggerId", "connectionId") REFERENCES "AgentBatch" ("id", "triggerId", "connectionId") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "AgentBatchEvent_eventId_connectionId_fkey" FOREIGN KEY ("eventId", "connectionId") REFERENCES "AgentEvent" ("id", "connectionId") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentBatch_evaluationId_key" ON "AgentBatch"("evaluationId");

-- CreateIndex
CREATE INDEX "AgentBatch_agentDefinitionId_idx" ON "AgentBatch"("agentDefinitionId");

-- CreateIndex
CREATE INDEX "AgentBatch_triggerId_agentDefinitionId_idx" ON "AgentBatch"("triggerId", "agentDefinitionId");

-- CreateIndex
CREATE INDEX "AgentBatch_openingEventId_connectionId_idx" ON "AgentBatch"("openingEventId", "connectionId");

-- CreateIndex
CREATE INDEX "AgentBatch_status_readyAt_id_idx" ON "AgentBatch"("status", "readyAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentBatch_id_triggerId_connectionId_key" ON "AgentBatch"("id", "triggerId", "connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentBatch_evaluationId_agentDefinitionId_openingEventId_triggerId_key" ON "AgentBatch"("evaluationId", "agentDefinitionId", "openingEventId", "triggerId");

-- CreateIndex
CREATE INDEX "AgentBatchEvent_batchId_triggerId_connectionId_idx" ON "AgentBatchEvent"("batchId", "triggerId", "connectionId");

-- CreateIndex
CREATE INDEX "AgentBatchEvent_eventId_connectionId_idx" ON "AgentBatchEvent"("eventId", "connectionId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentBatchEvent_triggerId_eventId_key" ON "AgentBatchEvent"("triggerId", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentEvaluation_id_agentDefinitionId_eventId_triggerId_key" ON "AgentEvaluation"("id", "agentDefinitionId", "eventId", "triggerId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentEvent_connectionId_slackReceiptOrder_key" ON "AgentEvent"("connectionId", "slackReceiptOrder");

-- Prisma omits this SQLite partial index when comparing migrations.
CREATE UNIQUE INDEX "AgentBatch_collecting_partition_key" ON "AgentBatch"(
    "triggerId", "definitionRevision", "triggerRevision", "activationGeneration", "connectionId", "partition"
) WHERE "status" = 'COLLECTING';

-- Mirror the evaluation index so SQLite can merge both streams in event order.
CREATE INDEX "AgentBatchEvent_projectHistory_idx" ON "AgentBatchEvent"(
    "historyProjectId", "historyObservedAt", "eventId", "historyReceivedAt", "batchId"
);

CREATE TRIGGER AgentBatchEvent_history_insert AFTER INSERT ON AgentBatchEvent
BEGIN
  UPDATE AgentBatchEvent
  SET historyProjectId = (SELECT d.projectId FROM AgentBatch b JOIN AgentDefinition d
                          ON d.id = b.agentDefinitionId WHERE b.id = NEW.batchId),
      (historyObservedAt, historyReceivedAt) = (SELECT observedAt, createdAt FROM AgentEvent WHERE id = NEW.eventId)
  WHERE batchId = NEW.batchId AND position = NEW.position;
END;

CREATE TRIGGER AgentDefinition_batch_history_move AFTER UPDATE OF projectId ON AgentDefinition
WHEN OLD.projectId IS NOT NEW.projectId
BEGIN
  UPDATE AgentBatchEvent SET historyProjectId = NEW.projectId
  WHERE batchId IN (SELECT id FROM AgentBatch WHERE agentDefinitionId = NEW.id);
END;

CREATE TRIGGER AgentEvent_batch_history_time AFTER UPDATE OF observedAt, createdAt ON AgentEvent
WHEN OLD.observedAt IS NOT NEW.observedAt OR OLD.createdAt IS NOT NEW.createdAt
BEGIN
  UPDATE AgentBatchEvent SET historyObservedAt = NEW.observedAt, historyReceivedAt = NEW.createdAt
  WHERE eventId = NEW.id;
END;
