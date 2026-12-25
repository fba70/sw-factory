import { describe, expect, test } from "@factory/testing/test";
import { AttemptNumber, BaseSnapshotBuildId, JobId, jobId, ProvisionHash, RepoFullName, SandboxGroupId, SandboxId, SnapshotId, sourceOf } from "./ids";

describe("JobId", () => {
  test.each(["linear:FAC-12", "github:acme/web#42", "slack:C123/1700000000.000100", "dashboard:job_01HX", "onboarding:acme/web", "onboarding:acme/web#2"])("accepts %p", (id) => {
    expect(JobId.safeParse(id).success).toBe(true);
  });

  test.each(["FAC-12", "jira:FAC-12", "linear:", "linear:has space", `linear:${"x".repeat(201)}`, ":FAC-1"])("refuses %p", (id) => {
    expect(JobId.safeParse(id).success).toBe(false);
  });

  test("builds from a source and an external id, and reads the source back", () => {
    const id = jobId("github", "acme/web#42");
    expect(id).toBe(JobId.parse("github:acme/web#42"));
    expect(sourceOf(id)).toBe("github");
    expect(() => jobId("linear", "two words")).toThrow();
  });
});

test("RepoFullName is owner/name", () => {
  expect(RepoFullName.safeParse("acme/web.app").success).toBe(true);
  for (const bad of ["acme", "acme/web/extra", "acme/", "a b/c"]) expect(RepoFullName.safeParse(bad).success, bad).toBe(false);
});

test("AttemptNumber is a positive integer", () => {
  expect(AttemptNumber.safeParse(1).success).toBe(true);
  for (const bad of [0, -1, 1.5]) expect(AttemptNumber.safeParse(bad).success, String(bad)).toBe(false);
});

describe.each([
  ["SandboxId", SandboxId],
  ["SandboxGroupId", SandboxGroupId],
  ["SnapshotId", SnapshotId],
] as const)("%s is an opaque token", (_, id) => {
  test.each(["sbx-18p4gdc2crku7bikc738990cg", "sbx_AbC123", "snap_9z", "default", "a".repeat(128)])("accepts %p", (token) => {
    expect(id.safeParse(token).success).toBe(true);
  });

  test.each(["", "-rf", "_x", " sbx-abc", "sbx-abc\n", "a/b", "..", "a.b", "a:b", "a;b", "$(id)", "a'b", "a%2Fb", "é", "a".repeat(129)])("refuses %p, which is unsafe in a path, a URL, a shell word or a key", (token) => {
    expect(id.safeParse(token).success).toBe(false);
  });
});

test("ProvisionHash is a lowercase sha256 and BaseSnapshotBuildId is base_<uuid>", () => {
  expect(ProvisionHash.safeParse("a".repeat(64)).success).toBe(true);
  for (const bad of ["a".repeat(63), "A".repeat(64), "g".repeat(64)]) expect(ProvisionHash.safeParse(bad).success, bad).toBe(false);
  expect(BaseSnapshotBuildId.safeParse("base_0b9f6c1e-3d2a-4c8e-9f00-1a2b3c4d5e6f").success).toBe(true);
  expect(BaseSnapshotBuildId.safeParse("0b9f6c1e-3d2a-4c8e-9f00-1a2b3c4d5e6f").success).toBe(false);
});
