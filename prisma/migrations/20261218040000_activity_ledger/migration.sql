-- The activity ledger has no foreign keys so rows outlive their workspace and session.
ALTER TABLE "UserSettings" ADD COLUMN "timeZone" TEXT;

CREATE TABLE "ActivityPrompt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "origin" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "reconstructed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL
);

CREATE TABLE "ActivityTurn" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "promptIds" JSONB NOT NULL,
    "startedAt" DATETIME NOT NULL,
    "endedAt" DATETIME,
    "outcome" TEXT,
    "interventions" JSONB NOT NULL,
    "commandSigs" JSONB NOT NULL,
    "touchedDirs" JSONB NOT NULL,
    "extractorVersion" INTEGER NOT NULL,
    "reconstructed" BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE "WorkspaceActivity" (
    "workspaceId" TEXT NOT NULL PRIMARY KEY,
    "projectId" TEXT NOT NULL,
    "projectName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "creationSource" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "archivedAt" DATETIME,
    "endedAt" DATETIME,
    "reconstructedAt" DATETIME,
    "prFacts" JSONB NOT NULL,
    "finalizedAt" DATETIME
);

CREATE INDEX "ActivityPrompt_createdAt_idx" ON "ActivityPrompt"("createdAt");
CREATE INDEX "ActivityPrompt_workspaceId_idx" ON "ActivityPrompt"("workspaceId");
CREATE UNIQUE INDEX "ActivityPrompt_sessionId_origin_sourceRef_key" ON "ActivityPrompt"("sessionId", "origin", "sourceRef");
CREATE INDEX "ActivityTurn_startedAt_idx" ON "ActivityTurn"("startedAt");
CREATE INDEX "ActivityTurn_workspaceId_idx" ON "ActivityTurn"("workspaceId");
CREATE UNIQUE INDEX "ActivityTurn_sessionId_startedAt_key" ON "ActivityTurn"("sessionId", "startedAt");
