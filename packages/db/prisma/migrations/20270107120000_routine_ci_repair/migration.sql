-- Additive: the previous release neither reads nor writes the new columns or table, and the
-- recreated trigger function only adds a condition on a column it never writes.
ALTER TABLE "routines" ADD COLUMN "gitEventFilter" TEXT NOT NULL DEFAULT 'all';
ALTER TABLE "routines" ADD COLUMN "runFirst" TEXT;
ALTER TABLE "tasks" ADD COLUMN "inbound" JSONB;

-- A run-first command runs before the model with no approval, so changing it clears the owner's
-- "Use my computer" approval like a prompt change does.
CREATE OR REPLACE FUNCTION clear_routine_computer_prompt_hash() RETURNS trigger
LANGUAGE plpgsql AS $clear$
BEGIN
  IF NEW."computerPromptHash" IS NOT NULL
     AND NEW."computerPromptHash" IS NOT DISTINCT FROM OLD."computerPromptHash"
     AND (NEW.prompt IS DISTINCT FROM OLD.prompt
       OR NEW.name IS DISTINCT FROM OLD.name
       OR NEW."userId" IS DISTINCT FROM OLD."userId"
       OR NEW."botId" IS DISTINCT FROM OLD."botId"
       OR NEW."runFirst" IS DISTINCT FROM OLD."runFirst"
       OR NEW."inChat"
       OR NEW.watch IS NOT NULL) THEN
    NEW."computerPromptHash" := NULL;
  END IF;
  RETURN NEW;
END;
$clear$;

CREATE TABLE "routine_event_runs" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "routineId" TEXT NOT NULL REFERENCES "routines"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "repository" TEXT NOT NULL,
  "pullRequest" INTEGER NOT NULL,
  "headSha" TEXT NOT NULL,
  "rerunNumber" INTEGER NOT NULL,
  "botCommit" BOOLEAN NOT NULL,
  "runId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "stopNotedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "routine_event_runs_pr_head_key"
  ON "routine_event_runs"("routineId", "repository", "pullRequest", "headSha", "rerunNumber");
CREATE INDEX "routine_event_runs_pr_created_idx"
  ON "routine_event_runs"("routineId", "repository", "pullRequest", "createdAt");

ALTER TABLE "routine_event_runs" ENABLE ROW LEVEL SECURITY;
CREATE POLICY routine_event_runs_system ON "routine_event_runs" USING ((SELECT app_rls_bypass()));
CREATE POLICY routine_event_runs_tenant ON "routine_event_runs"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
