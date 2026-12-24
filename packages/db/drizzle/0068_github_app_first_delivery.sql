ALTER TABLE "github_app" ADD COLUMN "first_delivery_at" timestamp with time zone;--> statement-breakpoint
UPDATE "github_app" SET "first_delivery_at" = (SELECT min("events"."created_at") FROM "events" WHERE "type" = 'delivery.recorded' AND split_part("stream", ':', 2) = 'github' AND "events"."created_at" >= "github_app"."created_at");
