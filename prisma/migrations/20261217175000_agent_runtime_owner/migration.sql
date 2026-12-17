ALTER TABLE "AgentSession" ADD COLUMN "runtimeOwnerId" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "runtimeIncarnationId" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "runtimeGroupId" INTEGER;
ALTER TABLE "AgentSession" ADD COLUMN "runtimeStartedAt" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "runtimeBlockReason" TEXT;
