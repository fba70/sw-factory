ALTER TABLE "attempts" ADD COLUMN "sandbox_released" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "pr_dispatched" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "has_commands" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "setup_step" text;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "setup_exit_code" integer;--> statement-breakpoint
ALTER TABLE "attempts" ADD COLUMN "facts_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "claim_tx" "xid8";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "turn_activity_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "facts_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "turns" ADD COLUMN "pr_fold" jsonb DEFAULT '{"state":"none","failure":null,"latest":null,"failedRuns":{},"dispatchedRuns":[]}'::jsonb NOT NULL;--> statement-breakpoint
UPDATE "jobs" SET "facts_version" = coalesce((SELECT max(e."stream_version") FROM "events" e WHERE e."stream" = 'job:' || "jobs"."id"), 0);--> statement-breakpoint
UPDATE "attempts" SET "facts_version" = coalesce((SELECT max(e."stream_version") FROM "events" e WHERE e."stream" = 'attempt:' || "attempts"."job" || '#' || "attempts"."n"), 0);--> statement-breakpoint
UPDATE "jobs" SET "claim_tx" = (SELECT e."tx" FROM "events" e WHERE e."stream" = 'job:' || "jobs"."id" AND e."type" = 'job.claimed' ORDER BY e."seq" LIMIT 1);--> statement-breakpoint
UPDATE "jobs" SET "turn_activity_at" = t."at" FROM (SELECT "job", max(coalesce("ended_at", "started_at", "requested_at")) AS "at" FROM "turns" GROUP BY "job") t WHERE t."job" = "jobs"."id";--> statement-breakpoint
UPDATE "attempts" SET "sandbox_released" = true WHERE EXISTS (SELECT 1 FROM "events" e WHERE e."stream" = 'job:' || "attempts"."job" AND e."type" = 'sandbox.released' AND (e."payload"->>'attempt')::int = "attempts"."n");--> statement-breakpoint
UPDATE "attempts" SET "pr_dispatched" = true WHERE EXISTS (SELECT 1 FROM "events" e WHERE e."stream" = 'attempt:' || "attempts"."job" || '#' || "attempts"."n" AND e."type" = 'pr.dispatched');--> statement-breakpoint
UPDATE "attempts" SET "has_commands" = true WHERE EXISTS (SELECT 1 FROM "events" e WHERE e."stream" = 'attempt:' || "attempts"."job" || '#' || "attempts"."n" AND e."type" = 'command.requested');--> statement-breakpoint
UPDATE "attempts" SET ("setup_step", "setup_exit_code") = (
  SELECT e."payload"->>'step', (e."payload"->>'exit_code')::int FROM "events" e
  WHERE e."stream" = 'attempt:' || "attempts"."job" || '#' || "attempts"."n" AND e."type" = 'workspace.set_up' AND e."payload"->>'ok' = 'false'
  ORDER BY e."seq" LIMIT 1
);--> statement-breakpoint
UPDATE "attempts" SET "facts_version" = 0 WHERE EXISTS (SELECT 1 FROM "events" e WHERE e."stream" = 'attempt:' || "attempts"."job" || '#' || "attempts"."n" AND e."type" IN ('pr.dispatched', 'pr.pushing', 'pr.failed', 'pr.opened'));--> statement-breakpoint
CREATE INDEX "jobs_board" ON "jobs" USING btree ("stage_at" DESC NULLS FIRST,"id") WHERE "jobs"."archived_at" is null;