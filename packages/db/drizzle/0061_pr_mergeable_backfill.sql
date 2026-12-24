LOCK TABLE "jobs" IN EXCLUSIVE MODE;--> statement-breakpoint
UPDATE "jobs" SET "pr_mergeable" = o."mergeable"
FROM (
  SELECT DISTINCT ON (e."job", (e."payload"->>'attempt')::int) e."job", (e."payload"->>'attempt')::int AS "attempt", e."payload"->'observation'->>'mergeable' AS "mergeable"
  FROM "events" AS e
  WHERE e."type" = 'pr.observed'
  ORDER BY e."job", (e."payload"->>'attempt')::int, e."seq" DESC
) AS o
WHERE o."job" = "jobs"."id" AND o."attempt" = "jobs"."attempt" AND "jobs"."pr_mergeable" IS DISTINCT FROM o."mergeable";
