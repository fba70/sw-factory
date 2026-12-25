CREATE TABLE "rate_limits" (
	"key" text PRIMARY KEY NOT NULL,
	"hits" integer NOT NULL,
	"ends_at" timestamp with time zone NOT NULL
);--> statement-breakpoint
ALTER TABLE "passkeys" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "passkeys" CASCADE;--> statement-breakpoint
ALTER TABLE "members" DROP CONSTRAINT "members_invited_has_token";--> statement-breakpoint
ALTER TABLE "members" DROP CONSTRAINT "members_active_has_account";--> statement-breakpoint
DROP INDEX "members_active_github_id";--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "login" text;--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "login";--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "email" text PRIMARY KEY NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "owner_binding" ADD COLUMN "user_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "owner_binding" ADD COLUMN "email" text NOT NULL;--> statement-breakpoint
CREATE INDEX "rate_limits_ends_at" ON "rate_limits" USING btree ("ends_at");--> statement-breakpoint
CREATE UNIQUE INDEX "members_active_user" ON "members" USING btree ("user_id") WHERE "members"."state" = 'active';--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "github_id";--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "github_login";--> statement-breakpoint
ALTER TABLE "members" DROP COLUMN "token_hash";--> statement-breakpoint
ALTER TABLE "owner_binding" DROP COLUMN "github_id";--> statement-breakpoint
ALTER TABLE "owner_binding" DROP COLUMN "github_login";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "github_login";--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_invited_expires" CHECK ("members"."state" <> 'invited' or "members"."expires_at" is not null);--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_active_has_user" CHECK ("members"."state" <> 'active' or "members"."user_id" is not null);