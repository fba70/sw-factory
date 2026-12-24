import { expect, test } from "@factory/testing/test";
import { addPasskeyError, deviceName } from "./add-passkey-form";

test("an old session is told to sign in again, and any other refusal keeps Better Auth's message", () => {
  expect(addPasskeyError({ code: "SESSION_NOT_FRESH", message: "Session is not fresh" })).toBe("Your sign-in is more than a day old. Sign out and sign in again to add a passkey.");
  expect(addPasskeyError({ code: "SOMETHING", message: "Passkey registration failed" })).toBe("Passkey registration failed");
  expect(addPasskeyError({})).toBe("The passkey was not added.");
});

test("a second passkey from the same device and a closed prompt say what happened", () => {
  expect(addPasskeyError({ code: "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED", message: "Previously registered" })).toBe("This device already has a passkey for this factory.");
  expect(addPasskeyError({ code: "ERROR_CEREMONY_ABORTED", message: "Registration cancelled" })).toContain("prompt was closed");
});

test("a passkey with no name is named after the browser and the system", () => {
  expect(deviceName("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")).toBe("Chrome on macOS");
  expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1")).toBe("Safari on iOS");
  expect(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox on Windows");
  expect(deviceName("curl/8")).toBe("Browser");
});
