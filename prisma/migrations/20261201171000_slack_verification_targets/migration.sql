-- CreateTable
CREATE TABLE "AgentSlackVerificationTarget" (
    "connectionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "messageTs" TEXT NOT NULL,

    PRIMARY KEY ("connectionId", "workspaceId", "appId", "channelId", "messageTs"),
    CONSTRAINT "AgentSlackVerificationTarget_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "AgentConnection" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
