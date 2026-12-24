import { expect, test } from "@factory/testing/test";
import { documentTitle, pageTitle, ROOT_TITLE } from "./page-title";

test("a page title leads with its most specific part, and the root template adds the app", () => {
  expect(pageTitle("Fix the login loop", "Jobs")).toEqual({ title: "Fix the login loop · Jobs" });
  expect(ROOT_TITLE.template.replace("%s", "Fix the login loop · Jobs")).toBe(documentTitle("Fix the login loop", "Jobs"));
  expect(documentTitle()).toBe(ROOT_TITLE.default);
});
