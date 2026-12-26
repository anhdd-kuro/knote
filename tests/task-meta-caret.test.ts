// The people and the date of a task stand right after its line, also while
// the caret of others is at the same place: the line makes room for its next
// sibling only (app/globals.css, `:has(+ span.task-meta)`), so a caret in
// between let a long text run under the date.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import * as Y from "yjs";

const win = new Window({ url: "https://flowplan.test/" });
for (const key of ["window", "document", "navigator", "Node", "HTMLElement", "HTMLButtonElement", "Element", "getComputedStyle", "MutationObserver", "DOMParser", "requestAnimationFrame"] as const) {
  if (!(key in globalThis)) Object.assign(globalThis, { [key]: key === "window" ? win : win[key] });
}
after(async () => {
  await win.happyDOM.close();
});

const { Editor, Extension } = await import("@tiptap/core");
const { Plugin } = await import("@tiptap/pm/state");
const { default: Collaboration } = await import("@tiptap/extension-collaboration");
const { documentExtensions } = await import("../modules/document-model/document-schema");
const { htmlState } = await import("../modules/document-model/document-server");
const { cursorSchema } = await import("../modules/document-model/cursor-protocol");
const { decorations } = await import("../modules/editor-kit/collaboration-cursors");
const { TaskDue } = await import("../modules/editor-kit/task-due-plugin");
const { absolutePositionToRelativePosition, ySyncPluginKey } = await import("@tiptap/y-tiptap");
type Peer = import("../modules/editor-kit/collaboration-cursors").Peer;

test("a task's people and date stay next to its line with one and with several carets of others there", () => {
  const doc = new Y.Doc();
  const people = JSON.stringify([{ id: "person-1", name: "Person 1" }]);
  Y.applyUpdate(doc, htmlState(`<ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-due="2030-05-06" data-assignees='${people}'><p>Bericht</p><p>weiter</p></li></ul>`));
  let shown: Peer[] = [];
  const Carets = Extension.create({
    name: "testCarets",
    addProseMirrorPlugins: () => [new Plugin({ props: { decorations: (state) => decorations(state, shown) } })],
  });
  const element = document.createElement("div");
  document.body.appendChild(element);
  // The carets' plugin first and last: the order does not come from there.
  for (const own of [[Carets, TaskDue], [TaskDue, Carets]]) {
    shown = [];
    const editor = new Editor({ element, extensions: [...documentExtensions, Collaboration.configure({ document: doc }), ...own] });
    // List, item, then the end of its first line: between it and the next.
    const line = editor.state.doc.firstChild!.firstChild!.firstChild!;
    const place = 2 + line.nodeSize;
    const sync = ySyncPluginKey.getState(editor.state)!;
    const at = Y.relativePositionToJSON(absolutePositionToRelativePosition(place, sync.type, sync.binding.mapping));
    for (const count of [0, 1, 3]) {
      shown = Array.from({ length: count }, (_, i) => ({
        id: `p${i}`, userId: `u${i}`, name: `Peer ${i}`, cursor: cursorSchema.parse({ anchor: at, head: at }), expiresInMs: 15_000, deadline: Date.now() + 15_000,
      }));
      editor.view.dispatch(editor.state.tr.setMeta("testCarets", true));
      const first = editor.view.dom.querySelector("li > div > p")!;
      const siblings = [...first.parentElement!.children].map((el) => el.classList[0] ?? el.tagName);
      assert.deepEqual(siblings, ["P", "task-meta", ...Array<string>(count).fill("collaborator-cursor"), "P"], `${count} carets`);
    }
    editor.destroy();
  }
});
