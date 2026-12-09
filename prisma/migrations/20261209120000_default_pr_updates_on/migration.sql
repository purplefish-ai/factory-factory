-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_UserSettings" (
    "turnLimitMinutes" INTEGER,
    "idleSessionSuspendMinutes" INTEGER DEFAULT 30,
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL DEFAULT 'default',
    "preferredIde" TEXT NOT NULL DEFAULT 'cursor',
    "customIdeCommand" TEXT,
    "newProjectDirectory" TEXT,
    "playSoundOnComplete" BOOLEAN NOT NULL DEFAULT true,
    "notificationSoundPath" TEXT,
    "childWorkspacesEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ticketDispatchPrompt" TEXT,
    "workspaceOrder" JSONB,
    "cachedSlashCommands" JSONB,
    "ratchetEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ratchetReplyToPrComments" BOOLEAN NOT NULL DEFAULT true,
    "ratchetReviewTriggerMode" TEXT NOT NULL DEFAULT 'CHANGES_REQUESTED',
    "defaultSessionProvider" TEXT NOT NULL DEFAULT 'CLAUDE',
    "defaultClaudeModel" TEXT NOT NULL DEFAULT 'sonnet',
    "defaultCodexModel" TEXT NOT NULL DEFAULT 'default',
    "defaultClaudeReasoningEffort" TEXT,
    "defaultCodexReasoningEffort" TEXT,
    "defaultWorkspacePermissions" TEXT NOT NULL DEFAULT 'STRICT',
    "automationPermissions" TEXT NOT NULL DEFAULT 'RELAXED',
    "reviewerSessionProvider" TEXT NOT NULL DEFAULT 'CODEX',
    "reviewerClaudeModel" TEXT,
    "reviewerCodexModel" TEXT,
    "postReviewToGitHub" BOOLEAN NOT NULL DEFAULT true,
    "voiceModeEnabled" BOOLEAN NOT NULL DEFAULT false,
    "deepgramApiKeyEncrypted" TEXT,
    "voiceTtsModel" TEXT NOT NULL DEFAULT 'flux-haley-en',
    "voiceTtsSpeed" REAL NOT NULL DEFAULT 1,
    "voiceUtteranceEndMs" INTEGER NOT NULL DEFAULT 1000,
    "voiceBargeInSustainedMs" INTEGER NOT NULL DEFAULT 16,
    "appearanceColorScheme" TEXT NOT NULL DEFAULT 'factory',
    "appearanceBackgroundColor" TEXT,
    "appearanceForegroundColor" TEXT,
    "appearanceFontScale" INTEGER NOT NULL DEFAULT 100,
    "appearanceFontSans" TEXT,
    "appearanceFontMono" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_UserSettings" ("appearanceBackgroundColor", "appearanceColorScheme", "appearanceFontMono", "appearanceFontSans", "appearanceFontScale", "appearanceForegroundColor", "automationPermissions", "cachedSlashCommands", "childWorkspacesEnabled", "createdAt", "customIdeCommand", "deepgramApiKeyEncrypted", "defaultClaudeModel", "defaultClaudeReasoningEffort", "defaultCodexModel", "defaultCodexReasoningEffort", "defaultSessionProvider", "defaultWorkspacePermissions", "id", "idleSessionSuspendMinutes", "newProjectDirectory", "notificationSoundPath", "playSoundOnComplete", "postReviewToGitHub", "preferredIde", "ratchetEnabled", "ratchetReplyToPrComments", "ratchetReviewTriggerMode", "reviewerClaudeModel", "reviewerCodexModel", "reviewerSessionProvider", "ticketDispatchPrompt", "turnLimitMinutes", "updatedAt", "userId", "voiceBargeInSustainedMs", "voiceModeEnabled", "voiceTtsModel", "voiceTtsSpeed", "voiceUtteranceEndMs", "workspaceOrder") SELECT "appearanceBackgroundColor", "appearanceColorScheme", "appearanceFontMono", "appearanceFontSans", "appearanceFontScale", "appearanceForegroundColor", "automationPermissions", "cachedSlashCommands", "childWorkspacesEnabled", "createdAt", "customIdeCommand", "deepgramApiKeyEncrypted", "defaultClaudeModel", "defaultClaudeReasoningEffort", "defaultCodexModel", "defaultCodexReasoningEffort", "defaultSessionProvider", "defaultWorkspacePermissions", "id", "idleSessionSuspendMinutes", "newProjectDirectory", "notificationSoundPath", "playSoundOnComplete", "postReviewToGitHub", "preferredIde", "ratchetEnabled", "ratchetReplyToPrComments", "ratchetReviewTriggerMode", "reviewerClaudeModel", "reviewerCodexModel", "reviewerSessionProvider", "ticketDispatchPrompt", "turnLimitMinutes", "updatedAt", "userId", "voiceBargeInSustainedMs", "voiceModeEnabled", "voiceTtsModel", "voiceTtsSpeed", "voiceUtteranceEndMs", "workspaceOrder" FROM "UserSettings";
DROP TABLE "UserSettings";
ALTER TABLE "new_UserSettings" RENAME TO "UserSettings";
CREATE UNIQUE INDEX "UserSettings_userId_key" ON "UserSettings"("userId");
CREATE INDEX "UserSettings_userId_idx" ON "UserSettings"("userId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

