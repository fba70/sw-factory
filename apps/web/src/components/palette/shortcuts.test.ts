import { expect, test } from "@factory/testing/test";
import { KEYS, layerKeyOf, pressedKey, SHORTCUTS, spokenKeys } from "./shortcuts";

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("the palette opens on Command+K on a Mac and Control+K elsewhere, never the other way round", () => {
  expect(layerKeyOf(key("k", { metaKey: true }), false, "mac")).toBe("palette");
  expect(layerKeyOf(key("k", { ctrlKey: true }), true, "mac"), "Control+K on a Mac stays delete-to-end-of-line").toBeNull();
  expect(layerKeyOf(key("k", { ctrlKey: true }), true, "other")).toBe("palette");
  expect(layerKeyOf(key("k", { metaKey: true }), false, "other")).toBeNull();
});

test("? opens the shortcuts only outside a field", () => {
  expect(layerKeyOf(key("?", { shiftKey: true }), false, "mac")).toBe("shortcuts");
  expect(layerKeyOf(key("?", { shiftKey: true }), true, "mac")).toBeNull();
});

test("a registered key matches its plain press in either case, and never with a modifier", () => {
  expect(pressedKey(KEYS.jobs.fullScreen, key("F"))).toBe("f");
  expect(pressedKey(KEYS.jobs.fullScreen, key("f", { metaKey: true }))).toBeNull();
  expect(pressedKey(KEYS.jobs.column, key("ArrowLeft"))).toBe("left");
  expect(pressedKey(KEYS.health.pick, key("3"))).toBe("digits");
  expect(pressedKey(KEYS.health.pick, key("0"))).toBeNull();
  expect(pressedKey(KEYS.anywhere.sidebar, key("["))).toBe("[");
});

test("the sheet lists every registered shortcut, each with a spoken name for every key", () => {
  const listed = SHORTCUTS.flatMap((group) => group.shortcuts);
  const registered = Object.values(KEYS).flatMap((group) => Object.values(group));
  expect(listed).toEqual(registered);
  for (const { keys, or = [] } of registered) for (const token of [...keys, ...or]) expect(spokenKeys([token], "mac")).not.toBe("");
});
