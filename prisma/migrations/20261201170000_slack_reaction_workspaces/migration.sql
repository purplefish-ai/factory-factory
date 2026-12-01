-- AlterTable
ALTER TABLE "AgentDefinition" ADD COLUMN "slackReactionSettings" JSONB;

-- CreateTable
CREATE TABLE "AgentSlackThreadBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "runId" TEXT NOT NULL,
    "threadKey" TEXT NOT NULL,
    "attempt" INTEGER NOT NULL,
    "connectionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadRootTs" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,
    "reactionTs" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "reactorId" TEXT NOT NULL,
    "canReply" BOOLEAN NOT NULL,
    "notifyOutcome" BOOLEAN NOT NULL,
    "notifyQuestion" BOOLEAN NOT NULL,
    CONSTRAINT "AgentSlackThreadBinding_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AgentRun" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentSlackDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "bindingId" TEXT NOT NULL,
    "lane" TEXT NOT NULL,
    "deliveryKey" TEXT NOT NULL,
    "contentDigest" TEXT,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attemptGeneration" INTEGER NOT NULL DEFAULT 0,
    "deadlineAt" DATETIME,
    "nextAttemptAt" DATETIME,
    "slackChannelId" TEXT,
    "slackMessageTs" TEXT,
    "permalink" TEXT,
    "reviewedAt" DATETIME,
    "reasonCode" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentSlackDelivery_bindingId_fkey" FOREIGN KEY ("bindingId") REFERENCES "AgentSlackThreadBinding" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_AgentEvaluation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "eventId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "agentDefinitionId" TEXT NOT NULL,
    "triggerId" TEXT NOT NULL,
    "definitionRevision" INTEGER NOT NULL,
    "triggerRevision" INTEGER NOT NULL,
    "activationGeneration" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "reasonCode" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "attemptCount" INTEGER NOT NULL DEFAULT 1,
    "nextAttemptAt" DATETIME,
    "configurationSnapshot" JSONB NOT NULL,
    "classifier" JSONB,
    "runId" TEXT,
    "coalescedRunId" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentEvaluation_eventId_connectionId_fkey" FOREIGN KEY ("eventId", "connectionId") REFERENCES "AgentEvent" ("id", "connectionId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentEvaluation_agentDefinitionId_fkey" FOREIGN KEY ("agentDefinitionId") REFERENCES "AgentDefinition" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentEvaluation_triggerId_agentDefinitionId_fkey" FOREIGN KEY ("triggerId", "agentDefinitionId") REFERENCES "AgentTrigger" ("id", "agentDefinitionId") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "AgentEvaluation_runId_agentDefinitionId_eventId_fkey" FOREIGN KEY ("runId", "agentDefinitionId", "eventId") REFERENCES "AgentRun" ("id", "agentDefinitionId", "eventId") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "AgentEvaluation_coalescedRunId_agentDefinitionId_fkey" FOREIGN KEY ("coalescedRunId", "agentDefinitionId") REFERENCES "AgentRun" ("id", "agentDefinitionId") ON DELETE NO ACTION ON UPDATE NO ACTION
);
INSERT INTO "new_AgentEvaluation" ("activationGeneration", "agentDefinitionId", "attemptCount", "classifier", "configurationSnapshot", "connectionId", "createdAt", "definitionRevision", "eventId", "expiresAt", "explanation", "id", "nextAttemptAt", "reasonCode", "runId", "status", "triggerId", "triggerRevision", "updatedAt") SELECT "activationGeneration", "agentDefinitionId", "attemptCount", "classifier", "configurationSnapshot", "connectionId", "createdAt", "definitionRevision", "eventId", "expiresAt", "explanation", "id", "nextAttemptAt", "reasonCode", "runId", "status", "triggerId", "triggerRevision", "updatedAt" FROM "AgentEvaluation";
DROP TABLE "AgentEvaluation";
ALTER TABLE "new_AgentEvaluation" RENAME TO "AgentEvaluation";
CREATE INDEX "AgentEvaluation_eventId_connectionId_idx" ON "AgentEvaluation"("eventId", "connectionId");
CREATE INDEX "AgentEvaluation_triggerId_agentDefinitionId_idx" ON "AgentEvaluation"("triggerId", "agentDefinitionId");
CREATE INDEX "AgentEvaluation_agentDefinitionId_createdAt_idx" ON "AgentEvaluation"("agentDefinitionId", "createdAt");
CREATE INDEX "AgentEvaluation_runId_agentDefinitionId_eventId_idx" ON "AgentEvaluation"("runId", "agentDefinitionId", "eventId");
CREATE INDEX "AgentEvaluation_coalescedRunId_agentDefinitionId_idx" ON "AgentEvaluation"("coalescedRunId", "agentDefinitionId");
CREATE INDEX "AgentEvaluation_expiresAt_idx" ON "AgentEvaluation"("expiresAt");
CREATE UNIQUE INDEX "AgentEvaluation_eventId_triggerId_definitionRevision_triggerRevision_activationGeneration_key" ON "AgentEvaluation"("eventId", "triggerId", "definitionRevision", "triggerRevision", "activationGeneration");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "AgentSlackThreadBinding_runId_key" ON "AgentSlackThreadBinding"("runId");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSlackThreadBinding_threadKey_attempt_key" ON "AgentSlackThreadBinding"("threadKey", "attempt");

-- CreateIndex
CREATE INDEX "AgentSlackDelivery_status_nextAttemptAt_id_idx" ON "AgentSlackDelivery"("status", "nextAttemptAt", "id");

-- CreateIndex
CREATE INDEX "AgentSlackDelivery_status_deadlineAt_id_idx" ON "AgentSlackDelivery"("status", "deadlineAt", "id");

-- CreateIndex
CREATE INDEX "AgentSlackDelivery_lane_kind_status_createdAt_id_idx" ON "AgentSlackDelivery"("lane", "kind", "status", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AgentSlackDelivery_bindingId_lane_deliveryKey_key" ON "AgentSlackDelivery"("bindingId", "lane", "deliveryKey");

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_id_agentDefinitionId_key" ON "AgentRun"("id", "agentDefinitionId");
