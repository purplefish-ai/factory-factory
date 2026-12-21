-- Proposals the Chief of Staff drafts for another project name that project here.
ALTER TABLE "AgentProposal" ADD COLUMN "targetProjectId" TEXT REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "AgentProposal_targetProjectId_idx" ON "AgentProposal"("targetProjectId");
