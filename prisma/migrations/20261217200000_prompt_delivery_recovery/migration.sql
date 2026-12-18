ALTER TABLE "PromptAuthority" ADD COLUMN "unusedProviderSessionId" TEXT;
ALTER TABLE "PromptAuthority" ADD COLUMN "replacementRevision" INTEGER;
ALTER TABLE "PromptAuthority" ADD COLUMN "deliveryFailure" JSONB;
