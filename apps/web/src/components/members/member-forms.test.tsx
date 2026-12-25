import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, mockModule, test } from "@factory/testing/test";
import * as navigation from "next/navigation";
import * as actions from "../../app/(dashboard)/settings/members/actions";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// Base UI picks its layout effect when first loaded; a file that loaded it before the DOM existed leaves the server no-op, and the dialogs never open.

// While this file runs, every member action fails as a dropped request does; other files, such as the server action
// tests, keep the real actions.
let faking = true;
const real = { ...actions };
const unreachable = () => Promise.reject(new TypeError("Failed to fetch"));
mockModule(import.meta.resolve("../../app/(dashboard)/settings/members/actions"), ({
  ...real,
  invite: (...args: Parameters<typeof real.invite>) => (faking ? unreachable() : real.invite(...args)),
  remove: (...args: Parameters<typeof real.remove>) => (faking ? unreachable() : real.remove(...args)),
}));
mockModule(import.meta.resolve("next/navigation"), ({ ...navigation, useRouter: () => (faking ? { refresh: () => {} } : navigation.useRouter()) }));

const { act, cleanup, fireEvent, render, within } = await import("@testing-library/react");
const { InviteActions, FreshInvitesProvider } = await import("./member-forms");

afterEach(cleanup);
afterAll(() => {
  faking = false;
  GlobalRegistrator.unregister();
});

/** Queries the document as it is now: `screen` binds the body of whichever file loaded Testing Library first. */
const page = () => within(document.body);

/** Opens the action's dialog and submits its form, as clicking its confirm button does. */
async function confirm(button: string, confirmLabel: string) {
  await act(async () => fireEvent.click(page().getByRole("button", { name: button })));
  const submit = await page().findByRole("button", { name: confirmLabel });
  await act(async () => fireEvent.submit(submit.closest("form")!));
}

test("a second failed action in an invite row replaces the first one's error instead of stacking a second", async () => {
  render(
    <FreshInvitesProvider>
      <InviteActions email="mona@example.com" version={1} removed={false} />
    </FreshInvitesProvider>,
  );
  await confirm("Revoke", "Revoke");
  expect(page().getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["Could not reach the factory. Try again."]);
  await confirm("Invite again", "Invite again");
  expect(page().getAllByRole("alert").map((alert) => alert.textContent)).toEqual(["Could not reach the factory. Try again."]);
});
