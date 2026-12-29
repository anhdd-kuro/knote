import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { Window } from "happy-dom";
import type { Field } from "../modules/shared/types";
import type { ShownError } from "../modules/ui/ui/ui";

const win = new Window({ url: "https://flowplan.test/" });
const browser = {
  window: win, document: win.document, HTMLElement: win.HTMLElement, Element: win.Element,
  HTMLInputElement: win.HTMLInputElement, IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(browser)) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}
after(() => win.happyDOM.close());

const { act, createElement: h, StrictMode } = await import("react");
const { createRoot } = await import("react-dom/client");
const styles = registerHooks({
  load(url, context, next) {
    return url.endsWith(".css") ? { shortCircuit: true, format: "module", source: "" } : next(url, context);
  },
});
const { CellInput } = await import("../modules/databases/ui/cell-input");
styles.deregister();
const { InlineCellEditor } = await import("../modules/databases/ui/inline-cell-editor");
const { setErrorToaster } = await import("../modules/ui/ui/ui");

const FIELD: Field = { id: "f", name: "Files", type: "files" };
const LONGER_THAN_THE_CLOSING = 400;

async function uploadInCell(t: TestContext, leaveTo: "nothing" | "elsewhere" | "layer", value: string[] = [], later: Promise<string>[] = []) {
  const host = document.body.appendChild(document.createElement("div"));
  const layer = document.body.appendChild(document.createElement("div"));
  if (leaveTo === "layer") layer.setAttribute("data-layer", "");
  const elsewhere = layer.appendChild(document.createElement("button"));
  const root = createRoot(host);
  const errors: ShownError[] = [];
  const stop = setErrorToaster((view) => errors.push(view));
  t.after(async () => {
    await act(async () => root.unmount());
    stop();
    host.remove();
    layer.remove();
  });
  const request = Promise.withResolvers<string>();
  const saved: unknown[] = [];
  let uploads = 0;
  const save = Promise.withResolvers<boolean>();
  const show = (urls: string[]) => act(async () => {
    const cell = h(CellInput, {
      field: FIELD, value: urls, members: [], related: {},
      upload: () => (uploads++ ? later[uploads - 2] : request.promise),
      onChange: (next) => {
        saved.push(next);
        return save.promise;
      },
    });
    root.render(h(StrictMode, null, h(InlineCellEditor, { children: cell, onClose: () => root.render(null) })));
  });
  await show(value);
  const picker = host.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(picker);
  Object.defineProperty(picker, "files", { configurable: true, value: [new win.File([], "a"), ...later.map(() => new win.File([], "b"))] });
  await act(async () => { picker.dispatchEvent(new window.Event("change", { bubbles: true })); });
  await act(async () => {
    if (leaveTo === "elsewhere") elsewhere.focus();
    else if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    if (leaveTo === "layer") {
      await wait(LONGER_THAN_THE_CLOSING);
      elsewhere.focus();
    }
    await wait(LONGER_THAN_THE_CLOSING);
  });
  const settle = async (done: () => void) => {
    await act(async () => done());
    await act(async () => wait(LONGER_THAN_THE_CLOSING));
  };
  return { host, elsewhere, errors, saved, show, request, save, settle, open: () => !!host.querySelector(".files-input") };
}

for (const leaveTo of ["nothing", "elsewhere"] as const) {
  test(`a slow upload in a table cell is attached after the focus went to ${leaveTo}`, async (t) => {
    const { errors, saved, request, save, settle, open } = await uploadInCell(t, leaveTo);
    assert.ok(open());
    await settle(() => request.resolve("https://example.org/a"));
    assert.deepEqual(saved, [["https://example.org/a"]]);
    assert.ok(open());
    await settle(() => save.resolve(true));
    assert.equal(open(), false);
    assert.deepEqual(errors, []);
  });
}

test("a slow upload in a table cell keeps the files somebody else added meanwhile", async (t) => {
  const { saved, show, request, settle } = await uploadInCell(t, "nothing");
  await show(["https://example.org/b"]);
  await settle(() => request.resolve("https://example.org/a"));
  assert.deepEqual(saved, [["https://example.org/b", "https://example.org/a"]]);
});

test("a failed upload in a left table cell says so once and the cell closes", async (t) => {
  const { errors, saved, request, settle, open } = await uploadInCell(t, "elsewhere");
  await settle(() => request.reject(new Error("upload failed")));
  assert.deepEqual(saved, []);
  assert.equal(errors.length, 1);
  assert.equal(open(), false);
});

test("a failed upload closes the cell once a menu opened meanwhile is left", async (t) => {
  const { elsewhere, errors, request, settle, open } = await uploadInCell(t, "layer");
  await settle(() => request.reject(new Error("upload failed")));
  assert.equal(errors.length, 1);
  assert.ok(open());
  await settle(() => elsewhere.blur());
  assert.equal(open(), false);
});

test("the second of two uploads fails: the first is attached and the failure is said", async (t) => {
  const second = Promise.withResolvers<string>();
  const { host, errors, saved, request, settle } = await uploadInCell(t, "nothing", [], [second.promise]);
  await settle(() => request.resolve("https://example.org/a"));
  await act(async () => host.querySelector<HTMLInputElement>('input[type="url"]')?.focus());
  await settle(() => second.reject(new Error("too large")));
  assert.deepEqual(saved, [["https://example.org/a"]]);
  assert.deepEqual(errors.map((error) => error.title), ["too large"]);
});

test("a cell that is full by the end of the upload says so once and closes", async (t) => {
  const { errors, saved, show, request, settle, open } = await uploadInCell(t, "elsewhere");
  const { MAX_CELL_FILES } = await import("../modules/database-model/file-cells");
  await show(Array.from({ length: MAX_CELL_FILES }, (_, i) => `https://example.org/${i}`));
  await settle(() => request.resolve("https://example.org/a"));
  assert.deepEqual(saved, []);
  assert.equal(errors.length, 1);
  assert.equal(open(), false);
});
