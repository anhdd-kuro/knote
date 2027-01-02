import type { InkPart, Part } from "../modules/unsent/ui/unsent-store";
import type { JsonMembers } from "../modules/shared/json-value";
import { z } from "zod";
// An open notebook gets its page's data again and again: a moment after it
// opened from its kept copy, and whenever somebody else – or the same
// person's iPad – changed it. The view takes over sheets, paper, contents
// and attachments, but never a state from before an own step
// (modules/notebooks/notebook-structure.ts, modules/notebooks/ui/notebook-view.tsx).
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, mount, pass } from "./helpers/react-page";
import { createElement as h } from "react";
import type { NotebookPayload, NotebookSheetData } from "../modules/notebooks/notebook";

// The server: commands wait until the test answers them.
type Call = { url: string; body: JsonMembers | null; answer: (value: NotebookPayload | { error: string }, status?: number) => void };
const calls: Call[] = [];
globalThis.fetch = (url, init) => {
  const body = init?.body ? z.record(z.string(), z.json()).parse(JSON.parse(String(init.body))) : null;
  if (!body) return Promise.resolve(Response.json({}));
  return new Promise<Response>((done) => calls.push({ url: String(url), body, answer: (value, status = 200) => done(Response.json(value, { status })) }));
};

const { setUnsentAccount, waitingParts } = await import("../modules/unsent/ui/unsent-store");
const { default: NotebookView } = await import("../modules/notebooks/ui/notebook-view");
const { notebookStructure, sheetAfterGone } = await import("../modules/notebooks/notebook-structure");
const { DEFAULT_PAPER } = await import("../modules/shared/notebook-paper");
const { emptyInk, withPage } = await import("../modules/shared/ink/model");

const stroke = (id: string) => ({ id, type: "pen" as const, color: "#1f1f1f", width: 1.6, points: [10, 10, 0.5, 60, 20, 0.6] });
const sheet = (id: string, more: Partial<NotebookSheetData> = {}): NotebookSheetData => ({ id, position: 0, paper: {}, background: null, ink: emptyInk(), version: 0, ...more });
const written = (id: string, version = 1) => ({ ink: withPage(emptyInk(), id, [stroke(`s-${id}`)]), version });
const notebook = (updatedAt: number, sheets: NotebookSheetData[], more: Partial<NotebookPayload> = {}): NotebookPayload => ({ paper: DEFAULT_PAPER, sheets, canEdit: true, outline: [], attachments: [], updatedAt, ...more });

async function open(t: TestContext, first: NotebookPayload, guest?: { token: string; clientId: string }) {
  calls.length = 0;
  localStorage.setItem("flowplan-notebook-thumbs", "1");
  const { host, draw, end } = mount();
  t.after(end);
  const errors: string[] = [];
  const show = async (data: NotebookPayload) => {
    await draw(h(NotebookView, { pageId: "11111111-1111-4111-8111-111111111111", userId: guest ? undefined : "u", guest, title: "Heft", notebook: data, editable: true, onError: (message: string) => { errors.push(message); } }));
    await pass();
  };
  await show(first);
  return {
    show,
    errors,
    close: () => draw(null),
    notice: () => host.querySelector(".notebook-notice")?.textContent,
    async duplicateStroke() {
      const lasso = [...host.querySelectorAll<HTMLButtonElement>('.ink-toolbar [role="radio"]')].find((button) => /lasso/i.test(button.getAttribute("aria-label") || ""));
      assert.ok(lasso);
      await act(async () => lasso.click());
      const page = host.querySelector<HTMLElement>('.notebook-sheet[data-sheet="b"]');
      assert.ok(page);
      await act(async () => { page.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
      await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true, cancelable: true })); });
    },
    sheets: () => [...host.querySelectorAll<HTMLElement>(".notebook-sheet")].map((s) => s.dataset.sheet),
    strokes: (id: string) => host.querySelectorAll(`.notebook-sheet[data-sheet="${id}"] .ink-strokes > g[clip-path] > path:not(.ink-draft):not(.ink-lasso)`).length,
    titles: () => [...host.querySelectorAll(".notebook-thumb-title")].map((s) => s.textContent),
    command: (action: string) => calls.find((c) => c.body?.action === action),
  };
}
const said = (updatedAt: number, sheets: NotebookSheetData[], more: { created?: string[] } = {}) => ({ ...notebook(updatedAt, sheets), ...more });

test("sheets added, deleted and renamed elsewhere show in the open notebook, with their ink", async (t) => {
  const view = await open(t, notebook(1, [sheet("a", written("a")), sheet("b")]));
  assert.deepEqual(view.sheets(), ["a", "b"]);
  await view.show(notebook(2, [sheet("c", written("c")), sheet("a", { ...written("a"), title: "Kapitel" })]));
  assert.deepEqual(view.sheets(), ["c", "a"]);
  assert.equal(view.strokes("c"), 1);
  assert.equal(view.strokes("a"), 1);
  assert.deepEqual(view.titles(), ["Kapitel"]);
});

test("an own step on its way is not undone by what was loaded before it, and nothing loaded meanwhile is lost", async (t) => {
  const start = [sheet("a"), sheet("b")];
  const view = await open(t, notebook(1, start));
  await act(async () => document.querySelector<HTMLButtonElement>(".notebook-add-end")!.click());
  const add = view.command("notebook.sheet.add")!;
  // Loaded again while the new sheet is on its way: with somebody's sheet "x".
  await view.show(notebook(2, [...start, sheet("x", written("x"))]));
  assert.deepEqual(view.sheets(), ["a", "b"], "waits for the own step");
  await act(async () => add.answer(said(3, [...start, sheet("x"), sheet("n")], { created: ["n"] })));
  await pass();
  assert.deepEqual(view.sheets(), ["a", "b", "x", "n"]);
  assert.equal(view.strokes("x"), 1, "its ink came with the page's data");
  // An answer the server read before the step comes last.
  await view.show(notebook(2, [...start, sheet("x", written("x"))]));
  assert.deepEqual(view.sheets(), ["a", "b", "x", "n"]);
});

test("a new order the server refuses is put back", async (t) => {
  const view = await open(t, notebook(1, [sheet("a"), sheet("b")]));
  await act(async () => {
    const thumb = document.querySelector<HTMLElement>(".notebook-thumb-open")!;
    thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
  });
  assert.deepEqual(view.sheets(), ["b", "a"], "at once on the screen");
  await act(async () => view.command("notebook.sheet.move")!.answer({ error: "Die Blätter haben sich inzwischen geändert." }, 409));
  await pass();
  assert.deepEqual(view.sheets(), ["a", "b"]);
  assert.equal(view.errors.length, 1);
});

test("copying the only sheet stays a copy when somebody adds one meanwhile", async (t) => {
  const { draw, end } = mount();
  t.after(end);
  const { TransferDialog } = await import("../modules/notebooks/ui/notebook-dialogs");
  const show = (canMove: boolean) => draw(h(TransferDialog, { open: true, pageId: "p", count: 1, canMove, onClose() {}, onTransfer() {} }));
  const chosen = () => [...document.querySelectorAll<HTMLInputElement>('input[name="notebook-transfer"]')].map((radio) => radio.checked);
  await show(false);
  assert.deepEqual(chosen(), [false, true]);
  await show(true);
  assert.deepEqual(chosen(), [false, true]);
});

test("which state is the newer one; unchanged parts stay the same object", () => {
  const first = notebookStructure(notebook(5, [sheet("a"), sheet("b")]));
  assert.equal(notebookStructure(notebook(4, [sheet("a")]), first), first);
  const same = notebookStructure(notebook(5, [sheet("a", written("a")), sheet("b")]), first);
  assert.equal(same.sheets, first.sheets, "only the ink changed");
  const next = notebookStructure({ paper: DEFAULT_PAPER, sheets: [sheet("b"), sheet("a", { bookmark: true })], updatedAt: 6 }, first);
  assert.equal(next.sheets[0], first.sheets[1]);
  assert.equal(next.sheets[1].bookmark, true);
  assert.equal(next.outline, first.outline, "an answer without the contents leaves them");
});

test("the sheet to be at once the current one went", () => {
  const before = ["a", "b", "c", "d"].map((id) => ({ id }));
  const left = (...ids: string[]) => ids.map((id) => ({ id }));
  assert.equal(sheetAfterGone(before, left("a", "c", "d"), "c"), "c");
  assert.equal(sheetAfterGone(before, left("a", "d"), "b"), "d");
  assert.equal(sheetAfterGone(before, left("a", "b"), "d"), "b");
});

// Exercise the real unsent writer and note list. The device can accept,
// delay or refuse the transaction that stores the ink.
function inkStore(t: TestContext, commit: () => Promise<boolean>) {
  setUnsentAccount("u", () => "Heft");
  const parts = new Map<string, Part<InkPart>>();
  class Transaction {
    oncomplete = () => {};
    onabort = () => {};
    objectStore() {
      return {
        put: (part: Part<InkPart>) => {
          const snapshot = structuredClone(part);
          commit().then((ok) => {
            if (!ok) return this.onabort();
            parts.set(part.key, snapshot);
            this.oncomplete();
          }).catch(() => this.onabort());
          return { result: part.key };
        },
        get: (key: string) => {
          queueMicrotask(() => this.oncomplete());
          return { result: parts.get(key) };
        },
        delete: (key: string) => {
          parts.delete(key);
          queueMicrotask(() => this.oncomplete());
          return { result: undefined };
        },
      };
    }
  }
  const original = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  const db = { transaction: () => new Transaction(), close() {} };
  const open = () => {
    const request = { result: db, onsuccess() {} };
    queueMicrotask(() => request.onsuccess());
    return request;
  };
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "indexedDB", original);
    else Reflect.deleteProperty(globalThis, "indexedDB");
    localStorage.clear();
  });
  return parts;
}

const unsaved = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const waitingInk = () => waitingParts<InkPart>("flowplan-ink:11111111-1111-4111-8111-111111111111::b");
const both = (version: number) => notebook(version, [sheet("a"), sheet("b", written("b"))]);
const removed = () => notebook(2, [sheet("a")]);

test("removing a sheet elsewhere waits for the device and leaves its strokes in Not sent after a flush", async (t) => {
  const commit = Promise.withResolvers<boolean>();
  const parts = inkStore(t, () => commit.promise);
  const view = await open(t, both(1));
  await view.duplicateStroke();
  assert.equal(view.strokes("b"), 2);
  assert.ok(unsaved());
  await view.show(removed());
  assert.equal(view.strokes("b"), 2, "still on screen during the write");
  await act(async () => commit.resolve(true));
  await pass();
  assert.deepEqual(view.sheets(), ["a"]);
  assert.match(view.notice() ?? "", /Nicht gesendet/);
  assert.equal(unsaved(), false);
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  await pass();
  assert.equal(parts.size, 1);
  const [copy] = await waitingInk();
  assert.equal(copy.content.base, 1);
  assert.equal(copy.content.before.length, 1);
  assert.equal(copy.content.items.length, 2);
  await view.show(both(3));
  assert.equal(view.strokes("b"), 2, "restoring the sheet takes the unsent ink back");
  assert.equal(view.notice(), undefined);
});

for (const guest of [false, true]) test(guest ? "an edit-link guest keeps a removed sheet open without storing ink" : "a refused device write leaves the removed sheet open and dirty", async (t) => {
  const save = t.mock.fn(async () => false);
  inkStore(t, save);
  const view = await open(t, both(1), guest ? { token: "edit", clientId: "browser" } : undefined);
  await view.duplicateStroke();
  await view.show(removed());
  assert.equal(view.strokes("b"), 2);
  assert.match(view.notice() ?? "", /nicht gespeichert/);
  assert.ok(unsaved());
  assert.equal(save.mock.callCount(), guest ? 0 : 1);
  await view.show(both(3));
  assert.equal(view.strokes("b"), 2);
});

test("a restored sheet is not forgotten by a late device write", async (t) => {
  const commit = Promise.withResolvers<boolean>();
  inkStore(t, () => commit.promise);
  const view = await open(t, both(1));
  await view.duplicateStroke();
  await view.show(removed());
  await view.show(both(3));
  await act(async () => commit.resolve(true));
  await pass();
  assert.equal(view.strokes("b"), 2);
  assert.ok(unsaved());
  assert.deepEqual(await waitingInk(), [], "the editor still owns this copy");
});

test("a stroke added during the device write survives closing the notebook", async (t) => {
  const first = Promise.withResolvers<boolean>();
  const save = t.mock.fn(async () => true);
  save.mock.mockImplementationOnce(() => first.promise);
  inkStore(t, save);
  const view = await open(t, both(1));
  await view.duplicateStroke();
  await view.show(removed());
  assert.equal(save.mock.callCount(), 1);
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true, cancelable: true })); });
  assert.equal(view.strokes("b"), 3);
  await act(async () => first.resolve(true));
  await pass();
  assert.deepEqual(view.sheets(), ["a"]);
  await view.close();
  await pass();
  const [copy] = await waitingInk();
  assert.equal(copy.content.items.length, 3);
  assert.equal(save.mock.callCount(), 2);
});

test("a failed save already in flight cannot discard the detached copy", async (t) => {
  inkStore(t, async () => true);
  const view = await open(t, both(1));
  await view.duplicateStroke();
  await act(async () => { window.dispatchEvent(new Event("pagehide")); });
  const save = calls.find((call) => call.url.includes("surface=b"));
  assert.ok(save);
  await view.show(removed());
  await act(async () => save.answer({ error: "Gone" }, 404));
  await pass();
  assert.deepEqual(view.sheets(), ["a"]);
  assert.equal(unsaved(), false);
  assert.match(view.notice() ?? "", /Nicht gesendet/);
  assert.equal((await waitingInk())[0].content.items.length, 2);
});

test("a device that kept the ink but could not list it in Not sent keeps the sheet open", async (t) => {
  const parts = inkStore(t, async () => true);
  const view = await open(t, both(1));
  await view.duplicateStroke();
  t.mock.method(localStorage, "setItem", () => { throw new Error("Quota"); });
  await view.show(removed());
  assert.equal(parts.size, 1);
  assert.equal(view.strokes("b"), 2);
  assert.match(view.notice() ?? "", /nicht gespeichert/);
  assert.ok(unsaved());
});
