ALTER TABLE "Workspace" ADD COLUMN "archiveIncomplete" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Workspace" ADD COLUMN "archiveAttemptId" TEXT;

-- Older versions used this case-sensitive message prefix as the only durable evidence.
-- Preserve updatedAt: recovery selects stale ARCHIVING rows by their pre-upgrade lease.
UPDATE "Workspace" SET "archiveIncomplete" = true
WHERE "status" IN ('FAILED', 'ARCHIVING') AND "initErrorMessage" GLOB 'Archive incomplete:*';
