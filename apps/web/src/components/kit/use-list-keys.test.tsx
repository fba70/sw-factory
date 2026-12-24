import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, fn, test } from "@factory/testing/test";

GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, cleanup, render, within } = await import("@testing-library/react");
const { innermostLayer, insideLayer, useListKeys } = await import("./use-list-keys");

afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

interface ListProps {
  ids: string[];
  onOpen: (id: string) => void;
  onEscape?: () => void;
  onMove?: (id: string) => void;
  ignore?: (event: KeyboardEvent) => boolean;
  moveOnRepeat?: boolean;
}

function List({ ids, onOpen, onEscape, onMove, ignore, moveOnRepeat }: ListProps) {
  const { getItemProps } = useListKeys({ ids, onOpen, onEscape, onMove, ignore, moveOnRepeat });
  return (
    <div>
      <input aria-label="Search" />
      <ul>
        {ids.map((id) => (
          <li key={id} {...getItemProps(id)}>
            {id}
          </li>
        ))}
      </ul>
    </div>
  );
}

const press = (key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
  });
const screen = () => within(document.body);
const active = () => document.querySelector("[data-active]")?.textContent ?? null;

test("J, K and the arrows move the active item; Enter opens it; Escape escapes", async () => {
  const onOpen = fn();
  const onEscape = fn();
  render(<List ids={["a", "b", "c"]} onEscape={onEscape} onOpen={onOpen} />);
  expect(active()).toBeNull();

  await press("j");
  await press("ArrowDown");
  expect(active()).toBe("b");
  expect(screen().getByText("b").getAttribute("aria-current")).toBe("true");
  expect(screen().getByText("a").hasAttribute("aria-current")).toBe(false);

  await press("k");
  await press("ArrowUp");
  expect(active()).toBe("a");

  await press("Enter");
  expect(onOpen).toHaveBeenCalledWith("a");
  await press("Escape");
  expect(onEscape).toHaveBeenCalledTimes(1);
});

test("keys typed into a field or pressed with a modifier do nothing", async () => {
  const onOpen = fn();
  render(<List ids={["a", "b"]} onOpen={onOpen} />);
  await press("j", screen().getByRole("textbox", { name: "Search" }));
  await press("j", document.body, { metaKey: true });
  expect(active()).toBeNull();
  await press("j");
  await press("Enter", screen().getByRole("textbox", { name: "Search" }));
  expect(onOpen).not.toHaveBeenCalled();
});

test("when the active item leaves the list, the item at its index becomes active", async () => {
  const { rerender } = render(<List ids={["a", "b", "c"]} onOpen={() => {}} />);
  await press("j");
  await press("j");
  expect(active()).toBe("b");
  rerender(<List ids={["a", "c"]} onOpen={() => {}} />);
  expect(active()).toBe("c");
});

test("a keyboard move focuses the active item, so Enter opens the highlighted row", async () => {
  const onOpen = fn();
  render(<List ids={["a", "b"]} onOpen={onOpen} />);
  await press("j");
  await press("j");
  expect(document.activeElement?.textContent).toBe("b");
  await press("Enter", document.activeElement ?? document.body);
  expect(onOpen).toHaveBeenCalledWith("b");
});

test("a held Enter opens once, and arrows on an empty list keep their default", async () => {
  const onOpen = fn();
  const { rerender } = render(<List ids={["a"]} onOpen={onOpen} />);
  await press("j");
  await press("Enter");
  await press("Enter", document.body, { repeat: true });
  expect(onOpen).toHaveBeenCalledTimes(1);

  rerender(<List ids={[]} onOpen={onOpen} />);
  const arrow = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  await act(() => {
    document.body.dispatchEvent(arrow);
  });
  expect(arrow.defaultPrevented).toBe(false);
});

test("keys inside a dialog belong to the dialog", async () => {
  const onEscape = fn();
  render(
    <>
      <List ids={["a", "b"]} onEscape={onEscape} onOpen={() => {}} />
      <div role="dialog">
        <button type="button">Inside</button>
      </div>
    </>,
  );
  const inside = screen().getByRole("button", { name: "Inside" });
  await press("j", inside);
  await press("Escape", inside);
  expect(active()).toBeNull();
  expect(onEscape).not.toHaveBeenCalled();
});

test("a dialog playing its exit animation no longer owns keys", () => {
  render(
    <div role="dialog" data-closed="">
      <button type="button">Closing</button>
    </div>,
  );
  expect(insideLayer(screen().getByRole("button", { name: "Closing" }))).toBe(false);
});

test("a closing menu inside an open dialog leaves its keys to the dialog", () => {
  render(
    <div role="dialog">
      <div role="menu" data-closed="">
        <button type="button">In a closing menu</button>
      </div>
    </div>,
  );
  expect(insideLayer(screen().getByRole("button", { name: "In a closing menu" }))).toBe(true);
});

test("the innermost open layer is the nearest one that is not closing", () => {
  render(
    <div role="dialog" data-testid="sheet">
      <button type="button">In the sheet</button>
      <div role="menu" data-testid="menu">
        <button type="button">In a menu</button>
      </div>
      <div role="menu" data-closed="">
        <button type="button">In a closing menu</button>
      </div>
    </div>,
  );
  const sheet = screen().getByTestId("sheet");
  expect(innermostLayer(screen().getByRole("button", { name: "In the sheet" }))).toBe(sheet);
  expect(innermostLayer(screen().getByRole("button", { name: "In a menu" }))).toBe(screen().getByTestId("menu"));
  expect(innermostLayer(screen().getByRole("button", { name: "In a closing menu" }))).toBe(sheet);
});

test("a listbox on the page is not a layer, but an open popup listbox is", () => {
  render(
    <>
      <div role="listbox" aria-label="Checks">
        <button role="option" aria-selected type="button">
          Page option
        </button>
      </div>
      <button aria-controls="popup" aria-expanded="true" role="combobox" type="button">
        Model
      </button>
      <div id="popup" role="listbox">
        <div role="option" aria-selected={false} tabIndex={-1}>
          Popup option
        </div>
      </div>
    </>,
  );
  expect(insideLayer(screen().getByRole("option", { name: "Page option" }))).toBe(false);
  expect(insideLayer(screen().getByRole("option", { name: "Popup option" }))).toBe(true);
});

test("J moves the list while a page listbox option has focus", async () => {
  render(
    <>
      <List ids={["a", "b"]} onOpen={() => {}} />
      <div role="listbox" aria-label="Checks">
        <button role="option" aria-selected type="button">
          Check
        </button>
      </div>
    </>,
  );
  await press("j", screen().getByRole("option", { name: "Check" }));
  expect(active()).toBe("a");
});

test("onMove reports key moves only: a list change that reassigns the active item never calls it", async () => {
  const onMove = fn();
  const { rerender } = render(<List ids={["a", "b", "c"]} onOpen={() => {}} onMove={onMove} />);
  await press("j");
  await press("j");
  expect(onMove.mock.calls).toEqual([["a"], ["b"]]);

  rerender(<List ids={["a", "c"]} onOpen={() => {}} onMove={onMove} />);
  expect(active()).toBe("c");
  await press("k");
  await press("k");
  rerender(<List ids={["c"]} onOpen={() => {}} onMove={onMove} />);
  expect(active()).toBe("c");
  expect(onMove.mock.calls).toEqual([["a"], ["b"], ["a"]]);
});

test("a move against the end of the list does not turn the next list change into a move", async () => {
  const onMove = fn();
  const { rerender } = render(<List ids={["a", "b"]} onOpen={() => {}} onMove={onMove} />);
  await press("j");
  await press("k");
  expect(onMove.mock.calls).toEqual([["a"]]);
  rerender(<List ids={["b"]} onOpen={() => {}} onMove={onMove} />);
  expect(active()).toBe("b");
  expect(onMove.mock.calls).toEqual([["a"]]);
});

test("keys the ignore filter claims leave the list and keep their default", async () => {
  const onOpen = fn();
  render(
    <>
      <List ids={["a", "b"]} onOpen={onOpen} ignore={(event) => event.target instanceof Element && event.target.closest("[data-panel]") !== null} />
      <section data-panel>
        <p tabIndex={-1}>Panel text</p>
      </section>
    </>,
  );
  const inside = screen().getByText("Panel text");
  const arrow = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
  await act(() => {
    inside.dispatchEvent(arrow);
  });
  await press("j", inside);
  await press("Enter", inside);
  expect(active()).toBeNull();
  expect(arrow.defaultPrevented).toBe(false);
  expect(onOpen).not.toHaveBeenCalled();
  await press("j");
  expect(active()).toBe("a");
});

test("a held key keeps moving by default", async () => {
  render(<List ids={["a", "b", "c"]} onOpen={() => {}} />);
  await press("j");
  await press("j", document.body, { repeat: true });
  expect(active()).toBe("b");
});

test("with moveOnRepeat off, a held arrow moves once and its repeats still keep the page from scrolling", async () => {
  const onMove = fn();
  render(<List ids={["a", "b", "c"]} onOpen={() => {}} onMove={onMove} moveOnRepeat={false} />);
  await press("ArrowDown");
  const repeats = ["ArrowDown", "ArrowDown", "j", "ArrowUp"].map((key) => new KeyboardEvent("keydown", { key, repeat: true, bubbles: true, cancelable: true }));
  for (const event of repeats) {
    await act(() => {
      document.body.dispatchEvent(event);
    });
  }
  expect(active()).toBe("a");
  expect(onMove.mock.calls).toEqual([["a"]]);
  expect(repeats.every((event) => event.defaultPrevented)).toBe(true);
});
