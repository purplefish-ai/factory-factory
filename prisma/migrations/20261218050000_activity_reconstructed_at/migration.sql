-- When provider history was last read to rebuild a workspace's missing ledger rows.
ALTER TABLE "WorkspaceActivity" ADD COLUMN "reconstructedAt" DATETIME;
