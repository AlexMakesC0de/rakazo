-- The watcher looks up a bot's runs for one root; build the index without blocking run writes.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "runs_rootMessageId_botId_createdAt_idx" ON "runs"("rootMessageId", "botId", "createdAt") WHERE "rootMessageId" IS NOT NULL;
