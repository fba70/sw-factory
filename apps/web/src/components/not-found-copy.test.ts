import { expect, test } from "@factory/testing/test";
import { notFoundParent, ownerOnlyArea } from "./not-found-copy";

test("a member's 404 names the owner-only area a path lies in, and nothing for Account or any other path", () => {
  expect(ownerOnlyArea("/settings")).toMatchObject({ label: "Settings" });
  expect(ownerOnlyArea("/settings/members")).toMatchObject({ label: "Settings" });
  expect(ownerOnlyArea("/repos")).toMatchObject({ label: "Repositories" });
  expect(ownerOnlyArea("/setup/github-app")).toMatchObject({ label: "Setup", why: "Setup changes how the factory works for everyone, so only the owner can open it." });
  expect(ownerOnlyArea("/settings/account")).toBeNull();
  expect(ownerOnlyArea("/settingsx")).toBeNull();
  expect(ownerOnlyArea("/jobs/bogus")).toBeNull();
});

test("a 404 under a section keeps that section as its crumb", () => {
  expect(notFoundParent("/jobs/bogus")).toEqual({ href: "/jobs", label: "Jobs" });
  expect(notFoundParent("/settings/nope")).toEqual({ href: "/settings", label: "Settings" });
  expect(notFoundParent("/nope")).toBeNull();
});
