-- Additive: a run's root message and the task lists bots carry across turns. The previous
-- release neither reads nor writes either, and the trigger only fills a column it ignores.
ALTER TABLE "runs" ADD COLUMN "rootMessageId" TEXT;
CREATE INDEX "runs_rootMessageId_botId_idx" ON "runs"("rootMessageId", "botId");

-- The root of a run the owner started, a retry, or a helper's result. Runs another bot's work
-- starts (bot messages, group hand-offs) copy the sender's root in code, which this keeps.
CREATE OR REPLACE FUNCTION set_run_root_message() RETURNS trigger
LANGUAGE plpgsql AS $root$
BEGIN
  IF NEW."rootMessageId" IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.trigger IN ('user', 'follow_up') AND NEW."sourceMessageId" IS NOT NULL THEN
    SELECT m.id INTO NEW."rootMessageId" FROM "messages" m
    WHERE m.id = NEW."sourceMessageId" AND m."authorUserId" = NEW."userId";
  END IF;
  IF NEW."rootMessageId" IS NULL AND NEW."retryOfRunId" IS NOT NULL THEN
    SELECT r."rootMessageId" INTO NEW."rootMessageId" FROM "runs" r WHERE r.id = NEW."retryOfRunId";
  END IF;
  -- A helper's result names the helper run; the helper has no root, its parent does.
  IF NEW."rootMessageId" IS NULL AND NEW.trigger = 'helper_result' AND NEW."delegatedFromRunId" IS NOT NULL THEN
    SELECT COALESCE(r."rootMessageId", p."rootMessageId") INTO NEW."rootMessageId"
    FROM "runs" r LEFT JOIN "runs" p ON p.id = r."delegatedFromRunId"
    WHERE r.id = NEW."delegatedFromRunId";
  END IF;
  RETURN NEW;
END;
$root$;
DROP TRIGGER IF EXISTS runs_set_root_message ON runs;
CREATE TRIGGER runs_set_root_message BEFORE INSERT ON runs
FOR EACH ROW EXECUTE FUNCTION set_run_root_message();

CREATE TABLE "task_lists" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "threadId" TEXT NOT NULL REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "rootMessageId" TEXT NOT NULL,
  "steps" JSONB NOT NULL,
  "state" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "task_lists_botId_threadId_state_idx" ON "task_lists"("botId", "threadId", "state");
-- One open list per bot and chat. Prisma cannot express a partial unique index.
CREATE UNIQUE INDEX "task_lists_open_bot_thread_key" ON "task_lists"("botId", "threadId")
  WHERE "state" = 'open';

ALTER TABLE "task_lists" ENABLE ROW LEVEL SECURITY;
CREATE POLICY task_lists_system ON "task_lists" USING ((SELECT app_rls_bypass()));
CREATE POLICY task_lists_tenant ON "task_lists"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
