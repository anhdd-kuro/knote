import assert from "node:assert/strict";
import { after, test } from "node:test";
import { KEPT_CURRENT_VALUE } from "../modules/databases/row-patch";
import { createRowChanges } from "../modules/databases/row-queue";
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

after(() => win.happyDOM.close());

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
  const writes: { next: unknown; base: unknown; version: unknown }[] = [];
  const queue = createRowChanges();
  let version = 1;
  const render = (key: string, value: ChecklistItem[]) => act(async () => root.render(createElement(CellInput, {
    key, field: { id: "items", type: "checklist", name: "Items" }, value, members: [], related: {},
    onChange: (next, from) => {
      const shown = key === "before" ? 1 : 2;
      return queue.run({
        action: "row.update", rowId: "r", version: shown, cells: { items: next },
        ...(from && { base: { items: from.value } }),
      }, () => shown, async (sent) => {
        writes.push({ next, base: sent.base, version: sent.version });
        return { rowVersion: ++version };
      });
    },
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
      { next: [second], base: undefined, version: 1 },
      { next: [{ ...second, done: true }], base: undefined, version: 2 },
      { next: [first, second], base: { items: [second] }, version: 1 },
    ]);
  } finally {
    dismissToast();
    await act(async () => root.unmount());
    host.remove();
  }
});

for (const outcome of ["refused", "pending refusal", "accepted", "empty reply"] as const) {
  test(`undo of a checklist removal with duplicate labels: ${outcome}`, async (t) => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    t.after(async () => {
      dismissToast();
      await act(async () => root.unmount());
      host.remove();
    });
    const item = { text: "A", done: false };
    const initial = [item, { ...item }, { text: "B", done: true }];
    const pending = Promise.withResolvers<boolean | null | object>();
    const writes: { next: unknown; base: unknown }[] = [];
    const render = (value: ChecklistItem[]) => act(async () => root.render(createElement(CellInput, {
      field: { id: "items", type: "checklist", name: "Items" }, value, members: [], related: {},
      onChange: (next, from) => {
        writes.push({ next, base: from?.value });
        return writes.length === 1 ? pending.promise : Promise.resolve(true);
      },
    })));
    await render(initial);
    await act(async () => host.querySelector<HTMLButtonElement>(".cell-check-remove")!.click());
    const undo = currentToast()?.action;
    assert.ok(undo);
    if (outcome === "refused") {
      await act(async () => pending.resolve(null));
      await render(structuredClone(initial));
      assert.equal(currentToast()?.action, undefined);
    }
    await act(async () => undo.run());
    assert.deepEqual(writes, [{ next: initial.slice(1), base: undefined }]);
    if (outcome !== "refused") await act(async () => pending.resolve(outcome === "empty reply" ? {} : outcome === "accepted"));
    if (outcome === "accepted" || outcome === "empty reply") {
      assert.deepEqual(writes[1], { next: initial, base: initial.slice(1) });
      assert.equal(writes.length, 2);
    } else {
      assert.equal(writes.length, 1);
    }
  });
}

test("a required checklist refuses the last removal without offering a duplicate on undo", async (t) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    dismissToast();
    await act(async () => root.unmount());
    host.remove();
  });
  const writes: unknown[] = [];
  await act(async () => root.render(createElement(CellInput, {
    field: { id: "items", type: "checklist", name: "Items" }, value: [{ text: "Required", done: false }],
    members: [], related: {}, keepRequired: true, onChange: (value) => { writes.push(value); },
  })));
  await act(async () => host.querySelector<HTMLButtonElement>(".cell-check-remove")!.click());
  assert.ok(host.querySelector('[role="alert"]'));
  assert.equal(currentToast()?.action, undefined);
  assert.deepEqual(writes, []);
});

test("keeping the current value after a checklist conflict invalidates Undo even after refresh", async (t) => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  t.after(async () => {
    dismissToast();
    await act(async () => root.unmount());
    host.remove();
  });
  assert.deepEqual(KEPT_CURRENT_VALUE, {});
  const original = [{ text: "A", done: false }, { text: "B", done: false }];
  const current = [original[0], { text: "B", done: true }];
  const answer = Promise.withResolvers<object>();
  const writes: unknown[] = [];
  const render = (value: ChecklistItem[]) => act(async () => root.render(createElement(CellInput, {
    field: { id: "items", type: "checklist", name: "Items" }, value, members: [], related: {},
    onChange: (next) => {
      writes.push(next);
      return writes.length === 1 ? answer.promise : Promise.resolve({});
    },
  })));
  await render(original);
  await act(async () => host.querySelector<HTMLButtonElement>(".cell-check-remove")!.click());
  const undo = currentToast()?.action;
  assert.ok(undo);
  // A 409 refreshes the row before the person chooses Keep current value.
  await render(current);
  await act(async () => answer.resolve(KEPT_CURRENT_VALUE));
  await act(async () => undo.run());
  assert.deepEqual(writes, [original.slice(1)]);
  assert.equal(currentToast()?.action, undefined);
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  assert.deepEqual(writes[1], [{ text: "A", done: true }, current[1]]);
});
