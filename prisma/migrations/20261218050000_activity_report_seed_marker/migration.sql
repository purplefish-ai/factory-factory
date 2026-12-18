-- Records that the Chief of Staff weekly report task was created, so it is never recreated.
CREATE TABLE "SeededTask" (
    "projectId" TEXT NOT NULL PRIMARY KEY,
    "seededAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
