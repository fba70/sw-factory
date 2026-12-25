ALTER TABLE "base_snapshots" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_calls" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "llm_closed_turns" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "task_attempts" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "base_snapshots" CASCADE;--> statement-breakpoint
DROP TABLE "llm_calls" CASCADE;--> statement-breakpoint
DROP TABLE "llm_closed_turns" CASCADE;--> statement-breakpoint
DROP TABLE "task_attempts" CASCADE;--> statement-breakpoint
DROP INDEX "warm_snapshots_one_building";--> statement-breakpoint
DROP INDEX "warm_snapshots_by_key";--> statement-breakpoint
DROP INDEX "warm_snapshots_ready";--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "compute_usd_per_hour" SET DEFAULT 0.3408;--> statement-breakpoint
CREATE UNIQUE INDEX "warm_snapshots_one_building" ON "warm_snapshots" USING btree ("repo") WHERE "warm_snapshots"."status" = 'building';--> statement-breakpoint
CREATE INDEX "warm_snapshots_by_key" ON "warm_snapshots" USING btree ("repo","warm_key","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "warm_snapshots_ready" ON "warm_snapshots" USING btree ("repo","recipe_hash","provision_hash","finished_at" DESC NULLS LAST) WHERE "warm_snapshots"."status" = 'ready';--> statement-breakpoint
ALTER TABLE "warm_snapshots" DROP COLUMN "sandbox_group_id";