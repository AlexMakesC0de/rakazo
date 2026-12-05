-- Additive: the unstick watcher's record and the check scheduled as a run with a root ends. The
-- previous release never reads the table, and its worker does not list the new job's name, so it
-- never takes a watcher.check job; this release's worker does.
CREATE TABLE "watcher_nudges" (
  "id" TEXT PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "botId" TEXT NOT NULL REFERENCES "bots"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "rootMessageId" TEXT NOT NULL,
  "stalledRunId" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "progressKey" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "watcher_nudges_stalledRunId_key" ON "watcher_nudges"("stalledRunId");
CREATE INDEX "watcher_nudges_botId_createdAt_idx" ON "watcher_nudges"("botId", "createdAt");
CREATE INDEX "watcher_nudges_botId_rootMessageId_idx" ON "watcher_nudges"("botId", "rootMessageId");

ALTER TABLE "watcher_nudges" ENABLE ROW LEVEL SECURITY;
CREATE POLICY watcher_nudges_system ON "watcher_nudges" USING ((SELECT app_rls_bypass()));
CREATE POLICY watcher_nudges_tenant ON "watcher_nudges"
  USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));

-- A run that served an owner's message and ended gets a check in the same transaction as its
-- status change: 10 minutes after it completed, 15 after it failed. Keyed to the run, so a retried
-- run that ends again moves its one check. Background helpers are never checked. The job returns
-- at once while WATCHER_MODE is off. Fresh installations create Graphile's schema after
-- application migrations.
CREATE OR REPLACE FUNCTION schedule_watcher_check() RETURNS trigger
LANGUAGE plpgsql AS $watch$
BEGIN
  IF to_regnamespace('graphile_worker') IS NOT NULL THEN
    PERFORM graphile_worker.add_job(
      'watcher.check',
      json_build_object('runId', NEW.id),
      run_at => now() + CASE WHEN NEW.status = 'failed'
        THEN interval '15 minutes' ELSE interval '10 minutes' END,
      job_key => 'watcher:' || NEW.id
    );
  END IF;
  RETURN NEW;
END;
$watch$;
DROP TRIGGER IF EXISTS runs_schedule_watcher_check ON runs;
CREATE TRIGGER runs_schedule_watcher_check AFTER UPDATE OF status ON runs
FOR EACH ROW
WHEN (
  NEW.status IS DISTINCT FROM OLD.status
  AND NEW.status IN ('completed', 'failed')
  AND NEW."rootMessageId" IS NOT NULL
  AND NEW.trigger <> 'helper'
)
EXECUTE FUNCTION schedule_watcher_check();
