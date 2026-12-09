import { describe, it } from "node:test";
import assert from "node:assert";
import vm from "node:vm";
import { SHORTCUT_BINDING, isReloadKey, shortcutFromBinding, shortcutScript, type ShortcutKey } from "../src/browser/shortcuts";

function key(overrides: Partial<ShortcutKey>): ShortcutKey {
  return { key: "r", metaKey: false, ctrlKey: false, altKey: false, repeat: false, ...overrides };
}

describe("the reload key", () => {
  it("is Cmd+R on a Mac and Ctrl+R elsewhere, with or without Shift", () => {
    assert.equal(isReloadKey(key({ metaKey: true }), true), true);
    assert.equal(isReloadKey(key({ metaKey: true, key: "R" }), true), true);
    assert.equal(isReloadKey(key({ ctrlKey: true }), false), true);
    assert.equal(isReloadKey(key({ ctrlKey: true }), true), false);
    assert.equal(isReloadKey(key({ metaKey: true }), false), false);
  });

  it("ignores other keys, Alt, both modifiers and a held key", () => {
    assert.equal(isReloadKey(key({}), true), false);
    assert.equal(isReloadKey(key({ metaKey: true, key: "t" }), true), false);
    assert.equal(isReloadKey(key({ metaKey: true, altKey: true }), true), false);
    assert.equal(isReloadKey(key({ metaKey: true, ctrlKey: true }), true), false);
    assert.equal(isReloadKey(key({ metaKey: true, repeat: true }), true), false);
  });
});

/** Runs the page script against a stand-in window and presses keys on it. */
function page(mac: boolean, withBinding = true) {
  const listeners: Array<{ type: string; fn: (e: unknown) => void; capture: boolean }> = [];
  const calls: unknown[] = [];
  const win: Record<string, unknown> = {
    addEventListener: (type: string, fn: (e: unknown) => void, capture: boolean) => listeners.push({ type, fn, capture }),
  };
  if (withBinding) win[SHORTCUT_BINDING] = (payload: unknown) => calls.push(payload);
  const context = vm.createContext({ window: win });
  vm.runInContext(shortcutScript(mac), context);
  vm.runInContext(shortcutScript(mac), context); // a second install is a no-op
  const press = (overrides: Partial<ShortcutKey>) => {
    const state = { prevented: false, stopped: false };
    const event = { ...key(overrides), preventDefault: () => (state.prevented = true), stopImmediatePropagation: () => (state.stopped = true) };
    for (const l of listeners) if (l.type === "keydown") l.fn(event);
    return state;
  };
  return { listeners, calls, press };
}

describe("the page's shortcut script", () => {
  it("installs one capture-phase listener however often it runs", () => {
    const { listeners } = page(true);
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0]?.capture, true);
  });

  it("hands Cmd+R to the binding and keeps it from the page", () => {
    const { calls, press } = page(true);
    assert.deepStrictEqual(press({ metaKey: true }), { prevented: true, stopped: true });
    assert.deepStrictEqual(calls, ["reload"]);
  });

  it("leaves every other key to the page", () => {
    const { calls, press } = page(true);
    assert.deepStrictEqual(press({ metaKey: true, key: "c" }), { prevented: false, stopped: false });
    assert.deepStrictEqual(press({ ctrlKey: true }), { prevented: false, stopped: false });
    assert.deepStrictEqual(calls, []);
  });

  it("uses Ctrl+R off a Mac", () => {
    const { calls, press } = page(false);
    press({ ctrlKey: true });
    assert.deepStrictEqual(calls, ["reload"]);
  });

  it("does nothing, and blocks nothing, without the binding", () => {
    const { press } = page(true, false);
    assert.deepStrictEqual(press({ metaKey: true }), { prevented: false, stopped: false });
  });
});

describe("binding calls", () => {
  it("accept only our binding's reload", () => {
    assert.equal(shortcutFromBinding({ name: SHORTCUT_BINDING, payload: "reload" }), "reload");
    assert.equal(shortcutFromBinding({ name: "other", payload: "reload" }), null);
    assert.equal(shortcutFromBinding({ name: SHORTCUT_BINDING, payload: "home" }), null);
    assert.equal(shortcutFromBinding(null), null);
  });
});
