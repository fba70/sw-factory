import { expect, test } from "@factory/testing/test";
import { codeMail, inviteMail, mailer, missingMailSettings, parseSender } from "./email";

const ENV = { NYLAS_API_KEY: "nyk_secret", EMAIL_FROM: "SW FACTORY <codes@mail.example.com>" };

function nylasThat(response: () => Response) {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: URL | string, init: RequestInit) => {
    requests.push({ url: String(url), init });
    return response();
  }) as unknown as typeof fetch;
  return { requests, fetchFn };
}

test("a mail goes out from the sender's own domain, with its text escaped", async () => {
  const { requests, fetchFn } = nylasThat(() => Response.json({ data: { id: "m1" } }));
  await mailer(ENV, fetchFn)(inviteMail("hubot@example.com", "https://factory.example/sign-in", "<b>octocat</b>"));
  expect(requests).toHaveLength(1);
  const { url, init } = requests[0]!;
  expect(url).toBe("https://api.us.nylas.com/v3/domains/mail.example.com/messages/send");
  expect(new Headers(init.headers).get("authorization")).toBe("Bearer nyk_secret");
  const body = JSON.parse(String(init.body)) as { body: string };
  expect(body).toMatchObject({ to: [{ email: "hubot@example.com" }], from: { name: "SW FACTORY", email: "codes@mail.example.com" } });
  expect(body.body).toContain("https://factory.example/sign-in");
  expect(body.body).not.toContain("<b>");
});

test("a connected mailbox sends as itself, even when EMAIL_FROM is set", async () => {
  const { requests, fetchFn } = nylasThat(() => Response.json({ data: { id: "m1" } }));
  await mailer({ ...ENV, NYLAS_GRANT_ID: "grant-1" }, fetchFn)(codeMail("hubot@example.com", "123456", 5));
  expect(requests[0]!.url).toBe("https://api.us.nylas.com/v3/grants/grant-1/messages/send");
  const body = JSON.parse(String(requests[0]!.init.body)) as Record<string, unknown>;
  expect(body.to).toEqual([{ email: "hubot@example.com" }]);
  expect(body).not.toHaveProperty("from");
});

test("NYLAS_API_URI picks the region", async () => {
  const { requests, fetchFn } = nylasThat(() => Response.json({}));
  await mailer({ ...ENV, NYLAS_API_URI: "https://api.eu.nylas.com" }, fetchFn)(codeMail("hubot@example.com", "123456", 5));
  expect(requests[0]!.url).toStartWith("https://api.eu.nylas.com/v3/");
});

test("a refused send throws without the key or the address in the error", async () => {
  const { fetchFn } = nylasThat(() => Response.json({ error: "nyk_secret hubot@example.com" }, { status: 401 }));
  await expect(mailer(ENV, fetchFn)(codeMail("hubot@example.com", "123456", 5))).rejects.toThrow("Nylas answered 401 to a send from mail.example.com");
});

test("a refused send names Nylas's error type", async () => {
  const { fetchFn } = nylasThat(() => Response.json({ error: { type: "insufficient_scopes", message: "hubot@example.com is refused" } }, { status: 403 }));
  await expect(mailer(ENV, fetchFn)(codeMail("hubot@example.com", "123456", 5))).rejects.toThrow("Nylas answered 403 (insufficient_scopes) to a send from mail.example.com");
});

test("production refuses to run without its mail settings, and development does not need them", () => {
  expect(missingMailSettings({ NODE_ENV: "production" })).toEqual(["NYLAS_API_KEY", "NYLAS_GRANT_ID or EMAIL_FROM"]);
  expect(missingMailSettings({ NODE_ENV: "production", NYLAS_API_KEY: "k", NYLAS_GRANT_ID: "g" })).toEqual([]);
  expect(() => mailer({ NODE_ENV: "production", NYLAS_API_KEY: "k" })).toThrow("set NYLAS_GRANT_ID or EMAIL_FROM.");
  expect(missingMailSettings({ NODE_ENV: "development" })).toEqual([]);
});

test.each([
  ["codes@example.com", { name: "SW FACTORY", email: "codes@example.com" }],
  ['"Our Factory" <codes@example.com>', { name: "Our Factory", email: "codes@example.com" }],
])("parseSender reads %p", (from, sender) => {
  expect(parseSender(from)).toEqual(sender);
});

test.each(["", "SW FACTORY", "Factory <codes>", "a@example.com, b@example.com"])("parseSender refuses %p", (from) => {
  expect(() => parseSender(from)).toThrow("EMAIL_FROM");
});
