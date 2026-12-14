ALTER TABLE "AgentSession" ADD COLUMN "actionTurnId" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "actionSourceHash" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "inferredAction" JSONB;
