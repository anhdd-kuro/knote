// A page without a name (modules/shared/untitled.ts) and the title field above it
// (modules/documents/ui/page-title-field.tsx): the placeholder is never text in it,
// and Enter goes on to the text.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { z } from "zod";

const win = new Window({ url: "https://flowplan.test/" });
const provide = <Value>(key: string, value: Value) => {
  Object.defineProperty(globalThis, key, { configurable: true, enumerable: true, writable: true, value });
};
for (const key of ["document", "Node", "HTMLElement", "Element", "HTMLTextAreaElement", "MutationObserver", "DOMParser", "getComputedStyle", "ResizeObserver", "Event", "KeyboardEvent"] as const) if (!(key in globalThis)) provide(key, win[key]);
provide("window", win);
provide("navigator", win.navigator);
provide("IS_REACT_ACT_ENVIRONMENT", true);
after(() => win.happyDOM.close());

const { UNTITLED, titleInField } = await import("../modules/shared/untitled");
const { textLoaded } = await import("../modules/editor-kit/typed-ahead");
const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { PageTitleField } = await import("../modules/documents/ui/page-title-field");
const { Editor } = await import("@tiptap/core");
const StarterKit = (await import("@tiptap/starter-kit")).default;

test("the name for a page without one is known in every language and shown as empty", () => {
  const names = readdirSync("locales").filter((file) => file.endsWith(".json")).map((file) => z.object({ Untitled: z.string() }).parse(JSON.parse(readFileSync(`locales/${file}`, "utf8"))).Untitled);
  assert.deepEqual([...UNTITLED].sort(), [...new Set(["Ohne Titel", "Untitled", ...names])].sort());
  for (const name of UNTITLED) assert.equal(titleInField(name), "");
  assert.equal(titleInField("Ohne Titel 2"), "Ohne Titel 2");
  assert.equal(titleInField("Mein Titel"), "Mein Titel");
});

test("Enter in the title: the caret goes to the start of the text", async () => {
  const article = document.createElement("article"),
    head = document.createElement("div"),
    body = document.createElement("div");
  article.append(head, body);
  document.body.append(article);
  const editor = new Editor({ element: body, extensions: [StarterKit], content: "<hr><h2>Heading</h2><p>Text</p>" });
  const root = createRoot(head);
  await React.act(async () => root.render(React.createElement(PageTitleField, { defaultValue: "Title" })));
  const field = head.querySelector("textarea")!;
  const enter = (composing = false) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: composing });
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };
  editor.commands.setTextSelection(12);
  // Still loading: what is typed would meet the loading document.
  assert.equal(enter(), true);
  assert.equal(editor.state.selection.from, 12);
  textLoaded(editor.view.dom);
  // A word being composed (Japanese, Chinese) takes its own Enter.
  assert.equal(enter(true), false);
  assert.equal(editor.state.selection.from, 12);
  assert.equal(enter(), true);
  assert.equal(editor.state.selection.from, 2);
  assert.equal(document.activeElement, editor.view.dom);
  await React.act(async () => root.unmount());
  editor.destroy();
});
