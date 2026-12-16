-- Descending keyset scans use the reverse order of these indexes.
CREATE UNIQUE INDEX "AgentEvent_observedAt_id_key" ON "AgentEvent"("observedAt", "id");
CREATE INDEX "AgentEvaluation_eventId_createdAt_id_idx" ON "AgentEvaluation"("eventId", "createdAt", "id");
