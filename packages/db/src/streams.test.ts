import { AttemptNumber, jobId } from "@factory/core";
import { expect, test } from "@factory/testing/test";
import { accountStream, attemptStream, InvalidStream, memberStream, parseStream, SETTINGS_STREAM, sourceStream } from "./streams";

test("a member stream names one lowercase email address and no job", () => {
  expect(parseStream(memberStream("mona-lisa@example.com"))).toEqual({ kind: "member", email: "mona-lisa@example.com" });
  for (const stream of ["member:Hubot@example.com", "member:", "member:hubot", "member:a:b@example.com"]) expect(() => parseStream(stream)).toThrow(InvalidStream);
});

test("an attempt stream splits on its last #, since a GitHub job id has one of its own", () => {
  const job = jobId("github", "acme/web#42");
  expect(parseStream(attemptStream(job, AttemptNumber.parse(2)))).toEqual({ kind: "attempt", job, attempt: AttemptNumber.parse(2) });
});

test("the settings stream is the one workspace stream and names no job", () => {
  expect(parseStream(SETTINGS_STREAM)).toEqual({ kind: "settings" });
  for (const stream of ["settings:", "settings:other"]) expect(() => parseStream(stream)).toThrow(InvalidStream);
});

test("an account stream names one user id, and a source stream one connected source", () => {
  expect(parseStream(accountStream("Xy_9-a"))).toEqual({ kind: "account", userId: "Xy_9-a" });
  expect(parseStream(sourceStream("linear"))).toEqual({ kind: "source", source: "linear" });
  for (const stream of ["account:", "account:a:b", "source:github", "source:"]) expect(() => parseStream(stream)).toThrow(InvalidStream);
});
