import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { ChecklistItem } from "../modules/shared/checklist-items";
import { Window } from "happy-dom";

const win = new Window({ url: "https://flowplan.test/" });
win.document.documentElement.lang = "de";
for (const [key, value] of Object.entries({
  window: win, document: win.document, HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement, HTMLSelectElement: win.HTMLSelectElement,
  HTMLOptGroupElement: win.HTMLOptGroupElement, Element: win.Element,
  MutationObserver: win.MutationObserver, Node: win.Node,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: win.requestAnimationFrame.bind(win),
  cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  IS_REACT_ACT_ENVIRONMENT: true,
})) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  after(() => {
    if (original) Object.defineProperty(globalThis, key, original);
    else Reflect.deleteProperty(globalThis, key);
  });
}

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { CellInput } = await import("../modules/databases/ui/cell-input");
const { currentToast, dismissToast } = await import("../modules/ui/ui/toast");

test("undo after reopening a checklist carries the earlier list as its conflict base", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const first = { text: "A", done: false };
  const second = { text: "B", done: false };
  const writes: { next: unknown; base: unknown }[] = [];
  const render = (key: string, value: ChecklistItem[]) => act(async () => root.render(createElement(CellInput, {
    key, field: { id: "items", type: "checklist", name: "Items" }, value, members: [], related: {},
    onChange: (next, from) => { writes.push({ next, base: from?.value }); },
  })));
  try {
    await render("before", [first, second]);
    await act(async () => host.querySelector<HTMLButtonElement>(".cell-check-remove")!.click());
    const undo = currentToast()?.action;
    assert.ok(undo);
    await render("reopened", [second]);
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => undo.run());
    assert.deepEqual(writes, [
      { next: [second], base: undefined },
      { next: [{ ...second, done: true }], base: undefined },
      { next: [first, second], base: [second] },
    ]);
  } finally {
    dismissToast();
    await act(async () => root.unmount());
    host.remove();
    await win.happyDOM.close();
  }
});
