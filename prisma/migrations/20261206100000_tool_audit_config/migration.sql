CREATE TABLE "ToolAuditConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "bucket" TEXT NOT NULL DEFAULT '',
    "region" TEXT NOT NULL DEFAULT '',
    "prefix" TEXT NOT NULL DEFAULT '',
    "profile" TEXT,
    "endpointUrl" TEXT,
    "kmsKeyId" TEXT,
    "awsCliPath" TEXT,
    "uploadIntervalSec" INTEGER NOT NULL DEFAULT 30,
    "installationId" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL
);
