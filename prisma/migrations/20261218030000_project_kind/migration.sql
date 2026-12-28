-- Existing projects are repositories. The Chief of Staff project is created at startup.
ALTER TABLE "Project" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'CODE';

CREATE INDEX "Project_kind_idx" ON "Project"("kind");
