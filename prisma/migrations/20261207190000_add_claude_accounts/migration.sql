CREATE TABLE "ClaudeAccount" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "label" TEXT NOT NULL,
  "configDir" TEXT,
  "identityKey" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ClaudeAccount_configDir_key" ON "ClaudeAccount"("configDir");
CREATE UNIQUE INDEX "ClaudeAccount_identityKey_key" ON "ClaudeAccount"("identityKey");
ALTER TABLE "AgentSession" ADD COLUMN "claudeAccountId" TEXT REFERENCES "ClaudeAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "AgentSession_claudeAccountId_idx" ON "AgentSession"("claudeAccountId");
