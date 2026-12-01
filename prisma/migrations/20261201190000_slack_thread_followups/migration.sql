ALTER TABLE "AgentConnection" ADD COLUMN "slackFollowupRevision" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "AgentSlackFollowup" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "connectionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadRootTs" TEXT NOT NULL,
    "replyTs" TEXT NOT NULL,
    "actorId" TEXT,
    "sourceUrl" TEXT,
    "text" TEXT,
    "bindingId" TEXT,
    "runId" TEXT,
    "sessionId" TEXT,
    "definitionRevision" INTEGER,
    "triggerRevision" INTEGER,
    "activationGeneration" INTEGER,
    "installationRevision" INTEGER,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "attemptGeneration" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME,
    "deadlineAt" DATETIME,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentSlackFollowup_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AgentConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AgentSlackFollowup_connectionId_workspaceId_appId_channelId_threadRootTs_idx" ON "AgentSlackFollowup"("connectionId", "workspaceId", "appId", "channelId", "threadRootTs");
CREATE INDEX "AgentSlackFollowup_status_nextAttemptAt_id_idx" ON "AgentSlackFollowup"("status", "nextAttemptAt", "id");
CREATE INDEX "AgentSlackFollowup_status_deadlineAt_id_idx" ON "AgentSlackFollowup"("status", "deadlineAt", "id");
CREATE INDEX "AgentSlackFollowup_sessionId_status_createdAt_id_idx" ON "AgentSlackFollowup"("sessionId", "status", "createdAt", "id");
CREATE INDEX "AgentSlackFollowup_expiresAt_id_idx" ON "AgentSlackFollowup"("expiresAt", "id");
CREATE INDEX "AgentSlackFollowup_createdAt_id_idx" ON "AgentSlackFollowup"("createdAt", "id");
CREATE UNIQUE INDEX "AgentSlackFollowup_connectionId_workspaceId_appId_channelId_replyTs_key" ON "AgentSlackFollowup"("connectionId", "workspaceId", "appId", "channelId", "replyTs");
CREATE INDEX "AgentSlackThreadBinding_connectionId_workspaceId_appId_channelId_threadRootTs_idx" ON "AgentSlackThreadBinding"("connectionId", "workspaceId", "appId", "channelId", "threadRootTs");
