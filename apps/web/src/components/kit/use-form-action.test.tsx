import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "@factory/testing/test";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, cleanup, fireEvent, render, within } = await import("@testing-library/react");
const { renderToString } = await import("react-dom/server");
const { hydrateRoot } = await import("react-dom/client");
const { redirect } = await import("next/navigation");
const { kindError, reachable, SERVER_FAILED, SERVER_FAILED_BARE, UNREACHABLE, UNREACHABLE_BARE, useFormAction } = await import("./use-form-action");

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

type State = { kind: "idle" } | { kind: "sent"; text: string } | { kind: "error"; message: string };
const idle: State = { kind: "idle" };

test("a request that never reached the server, or failed there, becomes the form's own error state", async () => {
  const offline = reachable<State, FormData>(async () => Promise.reject(new TypeError("Failed to fetch")), kindError);
  const crashed = reachable<State, FormData>(async () => Promise.reject(new Error("digest 123")), kindError);
  expect(await offline(idle, new FormData())).toEqual({ kind: "error", message: UNREACHABLE });
  expect(await crashed(idle, new FormData())).toEqual({ kind: "error", message: SERVER_FAILED });
});

test("a form with nothing typed, such as a lone button, does not claim to keep any input", async () => {
  const offline = reachable<State, FormData>(async () => Promise.reject(new TypeError("Failed to fetch")), kindError, { typed: false });
  const crashed = reachable<State, FormData>(async () => Promise.reject(new Error("digest 123")), kindError, { typed: false });
  expect(await offline(idle, new FormData())).toEqual({ kind: "error", message: UNREACHABLE_BARE });
  expect(await crashed(idle, new FormData())).toEqual({ kind: "error", message: SERVER_FAILED_BARE });
});

test("a redirect still navigates instead of turning into an error", async () => {
  const redirecting = reachable<State, FormData>(async () => redirect("/jobs/x"), kindError);
  await expect(redirecting(idle, new FormData())).rejects.toMatchObject({ digest: expect.stringContaining("NEXT_REDIRECT") });
});

function Steer({ send }: { send: (previous: State, form: FormData) => Promise<State> }) {
  const { state, pending, form } = useFormAction(send, idle, kindError);
  return (
    <form {...form} aria-label="Steer">
      <textarea name="text" aria-label="Message" defaultValue="" />
      <button type="submit" name="route" value="steer" disabled={pending}>
        Steer
      </button>
      {state.kind === "error" ? <p role="alert">{state.message}</p> : null}
      {state.kind === "sent" ? <p role="status">Sent {state.text}</p> : null}
    </form>
  );
}

test("a failed submit keeps the typed text and shows the error inline", async () => {
  const screen = within(render(<Steer send={async () => Promise.reject(new TypeError("Failed to fetch"))} />).container);
  const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "Use the staging database" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
  });
  expect((await screen.findByRole("alert")).textContent).toBe(UNREACHABLE);
  expect(box.value).toBe("Use the staging database");
});

test("a successful submit dispatches the typed fields", async () => {
  const screen = within(render(<Steer send={async (_previous, form) => ({ kind: "sent", text: String(form.get("text")) })} />).container);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "Retry" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Steer" }));
  });
  expect((await screen.findByRole("status")).textContent).toBe("Sent Retry");
});

test("the server-rendered form is inert until React hydrates it, so an early submit cannot post a client function", async () => {
  const send = async (): Promise<State> => ({ kind: "sent", text: "early" });
  const host = document.createElement("div");
  host.innerHTML = renderToString(<Steer send={send} />);
  document.body.append(host);
  const form = host.querySelector("form") as HTMLFormElement;
  expect(form.hasAttribute("inert")).toBe(true);
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(host, <Steer send={send} />);
  });
  expect(form.hasAttribute("inert")).toBe(false);
  await act(async () => root?.unmount());
  host.remove();
});
