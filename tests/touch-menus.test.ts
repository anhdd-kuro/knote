// A menu that opens on a right click needs a way by touch: iPhone and iPad
// send no `contextmenu`. Every file that listens for it says here which way
// that is, with the number of places; a new one fails until it has one.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..");
const PRESS = "a long press";
const WAYS = {
  "modules/screens/ui/database-phone.tsx": [1, `${PRESS} selects the card, "…" has the actions`],
  "modules/screens/ui/database-view.tsx": [3, `view tabs and column headers: ${PRESS}; records and option chips: a finger drags them, the actions are in the record's "…", the selection's bar and the field's settings`],
  "modules/documents/ui/document-block-controls.tsx": [1, "the block's handle opens the same menu"],
  "modules/app-shell/ui/frame-tabs.tsx": [1, PRESS],
  "modules/settings-kit/ui/history-buttons.tsx": [1, PRESS],
  "modules/notebooks/ui/ink/ink-layer.tsx": [1, "no menu, only keeps the browser's away"],
  "modules/ui/ui/item-menu.ts": [1, PRESS],
  "modules/ui/ui/long-press.ts": [1, PRESS],
  "modules/mail/ui/mail-view.tsx": [1, `${PRESS}; on phones it selects the row, "Mehr" of the selection's bar has the menu`],
  "modules/tasks/ui/my-records.tsx": [1, "a tap does the same"],
  "modules/tasks/ui/my-task-menu.tsx": [2, PRESS],
  "modules/tasks/ui/my-tasks-row.tsx": [1, "a tap does the same"],
  "modules/notebooks/ui/notebook-overview.tsx": [2, "no menu, only keeps the browser's away"],
  "modules/notebooks/ui/notebook-presentation.tsx": [1, "no menu, only keeps the browser's away"],
  "modules/office/ui/document/pointer-menu.tsx": [1, "the toolbar has the same commands"],
  "modules/office/ui/sheet-editor.tsx": [1, PRESS],
  "modules/office/ui/sheet/tabs.tsx": [1, "the arrow on the current sheet"],
  "modules/databases/ui/option-color-list.tsx": [1, "no menu, only keeps the browser's away"],
  "modules/app-shell/ui/page-tree-row.tsx": [1, PRESS],
  "modules/pdf/ui/pdf-viewer.tsx": [1, PRESS],
  "modules/ui/ui/pointer-drag.ts": [2, "no menu, only keeps the browser's away"],
  "modules/app-shell/ui/sidebar-tabs.tsx": [1, PRESS],
  "modules/app-shell/ui/sidebar-tools.tsx": [1, PRESS],
  "modules/tasks/ui/task-title-edit.tsx": [1, "no menu, keeps the row's away"],
  "modules/documents/ui/text-menu.tsx": [1, "selecting text"],
  "modules/whiteboards/ui/mindmap.tsx": [1, "the mind map's bar (not: delete only this topic, a finger held on a topic moves it)"],
  "modules/whiteboards/ui/whiteboard.tsx": [1, "modules/whiteboards/ui/mindmap.tsx"],
  "modules/app-shell/ui/sidebar/favorites-section.tsx": [3, PRESS],
  "modules/app-shell/ui/sidebar/sidebar-spaces.tsx": [1, PRESS],
  "modules/app-shell/ui/sidebar/recents-section.tsx": [1, PRESS],
  "modules/app-shell/ui/sidebar/sidebar-rows.tsx": [2, `the "…" beside a section's heading; while customising ${PRESS} shows the row's tools`],
  "modules/app-shell/ui/sidebar/use-space-tree.tsx": [1, PRESS],
  "modules/document-model/document-schema.ts": [1, PRESS],
} satisfies Record<string, [number, string]>;

test("every menu of a right click has a way by touch", () => {
  const found: Record<string, number> = {};
  for (const dir of ["modules", "app", "src"])
    for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(entry)) continue;
      const file = `${dir}/${entry}`;
      const code = readFileSync(join(root, file), "utf8").replace(/^\s*\/\/.*$/gm, "");
      const count = (code.match(/(?<!\.)\bonContextMenu(?:Capture)?\s*(?:=\{|:)|function onContextMenu|addEventListener\(\s*"contextmenu"/g) ?? []).length;
      if (count) found[file] = count;
    }
  assert.deepEqual(found, Object.fromEntries(Object.entries(WAYS).map(([file, [count]]) => [file, count])));
});
