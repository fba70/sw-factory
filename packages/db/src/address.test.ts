import { expect, test } from "@factory/testing/test";
import { directAddress, isPooled } from "./address";

const DIRECT = "postgres://u:hunter2@ep-calm-sea-123.eu-central-1.aws.neon.tech/db";
const POOLED = "postgres://u:hunter2@ep-calm-sea-123-pooler.eu-central-1.aws.neon.tech/db";

test("tells Neon's pooled address by its host name only", () => {
  expect(isPooled(POOLED)).toBe(true);
  expect(isPooled(DIRECT)).toBe(false);
  expect(isPooled("postgres://a-pooler:p@localhost:5432/x-pooler")).toBe(false);
  expect(isPooled("not an address")).toBe(false);
});

test("the direct address is DATABASE_URL_UNPOOLED, or a DATABASE_URL that is not pooled", () => {
  expect(directAddress({ DATABASE_URL: POOLED, DATABASE_URL_UNPOOLED: DIRECT })).toBe(DIRECT);
  expect(directAddress({ DATABASE_URL: DIRECT })).toBe(DIRECT);
  expect(() => directAddress({})).toThrow("DATABASE_URL_UNPOOLED is not set");
});

test("refuses a pooled address without printing it", () => {
  for (const env of [{ DATABASE_URL: POOLED }, { DATABASE_URL_UNPOOLED: POOLED }]) {
    let message = "";
    try {
      directAddress(env);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("set DATABASE_URL_UNPOOLED");
    expect(message).not.toContain("hunter2");
  }
});
