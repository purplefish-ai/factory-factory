-- CreateTable
CREATE TABLE "PromptAuthority" (
    "sessionId" TEXT NOT NULL PRIMARY KEY,
    "generation" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "hold" TEXT,
    CONSTRAINT "PromptAuthority_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "HumanSubmission" (
    "sequence" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "acceptedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fingerprint" TEXT NOT NULL,
    "submitted" JSONB NOT NULL,
    "desired" JSONB NOT NULL,
    "binding" JSONB NOT NULL,
    "generation" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "position" INTEGER NOT NULL,
    "retryAt" DATETIME,
    "replaces" TEXT,
    "groupId" TEXT,
    "disposition" TEXT NOT NULL DEFAULT 'queued',
    "attemptId" TEXT,
    CONSTRAINT "HumanSubmission_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "PromptAuthority" ("sessionId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "HumanSubmission_sessionId_attemptId_fkey" FOREIGN KEY ("sessionId", "attemptId") REFERENCES "PromptAttempt" ("sessionId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION
);

-- CreateTable
CREATE TABLE "PromptAttempt" (
    "sessionId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "members" JSONB NOT NULL,
    "mode" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "binding" JSONB NOT NULL,
    "runtimeId" TEXT NOT NULL,
    "generation" TEXT NOT NULL,
    "evidence" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'unknown',
    "decision" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY ("sessionId", "id"),
    CONSTRAINT "PromptAttempt_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "PromptAuthority" ("sessionId") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "HumanSubmission_sessionId_disposition_position_idx" ON "HumanSubmission"("sessionId", "disposition", "position");

-- CreateIndex
CREATE INDEX "HumanSubmission_sessionId_attemptId_idx" ON "HumanSubmission"("sessionId", "attemptId");

-- CreateIndex
CREATE INDEX "HumanSubmission_disposition_retryAt_sessionId_idx" ON "HumanSubmission"("disposition", "retryAt", "sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "HumanSubmission_sessionId_messageId_key" ON "HumanSubmission"("sessionId", "messageId");

-- CreateIndex
CREATE INDEX "PromptAttempt_sessionId_outcome_decision_createdAt_idx" ON "PromptAttempt"("sessionId", "outcome", "decision", "createdAt");

INSERT INTO "PromptAuthority" ("sessionId","generation") SELECT "id", lower(hex(randomblob(16))) FROM "AgentSession";
