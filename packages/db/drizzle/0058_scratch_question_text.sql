UPDATE "jobs" AS j SET "question" = jsonb_set(j."question", '{text}', to_jsonb(
  'No PR: the workspace has no GitHub remote (' || regexp_replace(f.payload->>'detail', '\y([0-9a-f]{7})[0-9a-f]{33}\y', '\1', 'g') || '). There is no branch to open a PR from.'
))
FROM "jobs" AS r
CROSS JOIN LATERAL (
  SELECT e.payload FROM "events" AS e
  WHERE e.stream = 'attempt:' || r.id || '#' || r.attempt AND e.type = 'pr.failed' AND e.payload->>'turn_id' = r."question"->>'turn'
  ORDER BY e.stream_version DESC LIMIT 1
) AS f
WHERE j.id = r.id AND r."question"->>'source' = 'factory' AND r."question"->>'id' = 'q:' || (r."question"->>'turn') || ':pr' AND f.payload->>'reason' = 'scratch_workspace';
