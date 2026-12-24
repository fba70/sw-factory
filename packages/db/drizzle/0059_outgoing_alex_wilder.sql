CREATE TABLE "webhook_runs" (
	"request_id" text PRIMARY KEY NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"finished_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webhook_runs_outcome" CHECK ("webhook_runs"."outcome" in ('configured', 'no_hook', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "webhook_runs_finished_at" ON "webhook_runs" USING btree ("finished_at");