import { test } from "node:test";
import assert from "node:assert/strict";
import { REDO_AFTER_KEYS_MS, editorCanRedo, keepNativeRedoAfterKeys, nativeUndoStep, undoKeyStep } from "../modules/document-model/native-undo";

const key = (key: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) => ({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

test("which keys and input events undo and redo", () => {
  assert.equal(undoKeyStep(key("z", { metaKey: true })), "undo");
  assert.equal(undoKeyStep(key("z", { ctrlKey: true })), "undo");
  assert.equal(undoKeyStep(key("Z", { metaKey: true, shiftKey: true })), "redo");
  assert.equal(undoKeyStep(key("y", { ctrlKey: true })), "redo");
  assert.equal(undoKeyStep(key("z")), null);
  assert.equal(undoKeyStep(key("z", { metaKey: true, altKey: true })), null);
  assert.equal(nativeUndoStep("historyUndo"), "undo");
  assert.equal(nativeUndoStep("historyRedo"), "redo");
  assert.equal(nativeUndoStep("insertText"), null);
});

// #1987: after an undo by key the browser gets its step once the keys rest,
// only while there is something to redo, and never while an IME composes.
test("the menu's redo after an undo by key: when it is prepared", async (t) => {
  const { Window } = await import("happy-dom");
  const window = new Window();
  const { Schema } = await import("@tiptap/pm/model");
  const { EditorState } = await import("@tiptap/pm/state");
  const { history, undo } = await import("@tiptap/pm/history");
  const schema = new Schema({ nodes: { doc: { content: "text*" }, text: {} } });
  let state = EditorState.create({ schema, plugins: [history()] });
  state = state.apply(state.tr.insertText("a"));
  const asked: string[] = [];
  Object.assign(globalThis, { document: window.document, window, MutationObserver: window.MutationObserver });
  const { EditorView } = await import("@tiptap/pm/view");
  const view = new EditorView(document.body, { state });
  t.after(() => view.destroy());
  view.dom.tabIndex = 0;
  view.dom.focus();
  let composing = false;
  Object.defineProperty(view, "composing", { get: () => composing });
  const doc = window.document;
  const original = Object.getOwnPropertyDescriptor(doc, "defaultView");
  Object.defineProperty(doc, "defaultView", { configurable: true, get: () => {
    asked.push("prepared");
    return null;
  } });
  t.after(() => {
    if (original) Object.defineProperty(doc, "defaultView", original);
    else Reflect.deleteProperty(doc, "defaultView");
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const rest = () => t.mock.timers.tick(REDO_AFTER_KEYS_MS);
  assert.equal(editorCanRedo(view), false);
  keepNativeRedoAfterKeys(view);
  rest();
  assert.deepEqual(asked, [], "nothing to redo");
  undo(state, (tr) => view.updateState(state.apply(tr)));
  asked.length = 0;
  assert.equal(editorCanRedo(view), true);
  composing = true;
  keepNativeRedoAfterKeys(view);
  rest();
  assert.deepEqual(asked, [], "an IME composes");
  composing = false;
  keepNativeRedoAfterKeys(view);
  keepNativeRedoAfterKeys(view);
  assert.deepEqual(asked, [], "not in the keystroke");
  rest();
  assert.deepEqual(asked, ["prepared"], "once");
});
