import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "@factory/testing/test";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { cleanup, render } = await import("@testing-library/react");
const { useLiveTitle } = await import("./inbox-title");
const { inboxPageTitle } = await import("@/lib/page-title");

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

function Title({ title }: { title: string }) {
  useLiveTitle(title);
  return null;
}

test("the live count wins on mount when it already moved past the server's, and a later change follows", () => {
  document.title = "Inbox (2) · Marshal Factory";
  const { rerender, unmount } = render(<Title title="Inbox (3) · Marshal Factory" />);
  expect(document.title).toBe("Inbox (3) · Marshal Factory");
  rerender(<Title title="Inbox (4) · Marshal Factory" />);
  expect(document.title).toBe("Inbox (4) · Marshal Factory");
  unmount();
});

test("a matching title writes nothing, and leaving never writes over the next page", () => {
  document.title = "Inbox (2) · Marshal Factory";
  const { unmount } = render(<Title title="Inbox (2) · Marshal Factory" />);
  expect(document.title).toBe("Inbox (2) · Marshal Factory");
  unmount();
  document.title = "Jobs · Marshal Factory";
  expect(document.title).toBe("Jobs · Marshal Factory");
});

test("the Inbox title counts what needs the owner, and drops the count at zero", () => {
  expect(inboxPageTitle(4)).toBe("Inbox (4)");
  expect(inboxPageTitle(0)).toBe("Inbox");
});
