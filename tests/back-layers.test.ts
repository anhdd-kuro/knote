// Back closes what lies on top (modules/ui/back-layers.ts, modules/settings-kit/app-back.ts,
// modules/settings-kit/phone-back.ts). Radix and aria-modal dialogs are found in the
// document; a popover or menu made by hand has to register, or back on a
// phone leaves the page under it, or closes the sheet it stands in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { parse } from "@babel/parser";
import type { JSXOpeningElement, Node } from "@babel/types";
import { z } from "zod";

const root = join(import.meta.dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
// useBarPopover (whiteboard/item-tools.tsx) is useMenuKeys for the board's bar.
const REGISTERS = /\b(useBackLayer|useMenuKeys|useBarPopover|addBackCloser)(<[^>]*>)?\(/;

// Layers back does not close, each with its reason.
const EXEMPT = {
  "modules/chat/ui/chat-call.tsx": "the notice of a call that begins: it lies beside the page and waits for no answer",
  "modules/ui/ui/confirm-dialog.tsx": "Radix' dialog (data-state) with its role set",
  "modules/documents/ui/link-preview.tsx": "a contact's card at its link: leaving the link closes it",
  "modules/ui/ui/menu-sheet.tsx": "the menu inside Radix' sheet, which carries the data-state back looks for",
  "modules/publishing/ui/public-calendar-grid.tsx": "a page for visitors, without the app's back",
  "modules/documents/ui/text-menu.tsx": "the tools of a text selection: they go with the selection",
  "modules/whiteboards/ui/rack-panels.tsx": "the library beside the board; on phones a Modal",
  "modules/whiteboards/ui/shape-library.tsx": "the library beside the board; on phones a Modal",
  "modules/whiteboards/ui/facilitation.tsx": "whiteboard.tsx registers its panel (toolPanel)",
} satisfies Record<string, string>;

const LAYER = /^(dialog|menu|alertdialog)$/;
// Layers written as JSX: role="dialog|menu|alertdialog" without aria-modal
// (back finds a modal one in the document).
const typed = z.object({ type: z.string() });
const syntaxNode = z.custom<Node>((value) => typed.safeParse(value).success);
const below = (node: Node) => Object.values(node).flat().flatMap((value) => syntaxNode.safeParse(value).data ?? []);
function jsxLayers(text: string) {
  const found: number[] = [];
  const look = (node: JSXOpeningElement) => {
    const line = node.loc!.start.line;
    // Base UI's popover: a dialog without aria-modal or data-state.
    if (node.name.type === "JSXMemberExpression" && node.name.object.type === "JSXIdentifier" && node.name.object.name === "Popover" && node.name.property.name === "Popup") found.push(line);
    const value = (wanted: string) => {
      const at = node.attributes.flatMap((a) => (a.type === "JSXAttribute" && a.name.name === wanted ? [a.value] : []))[0];
      return at ? text.slice(at.start!, at.end!) : "";
    };
    const modal = value("aria-modal");
    const roles = [...value("role").matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    if (roles.some((r) => LAYER.test(r)) && (!modal || modal.includes("false"))) found.push(line);
  };
  const visit = (node: Node) => {
    if (node.type === "JSXOpeningElement") look(node);
    below(node).forEach(visit);
  };
  visit(syntaxNode.parse(parse(text, { sourceType: "module", plugins: ["typescript", "jsx"] }).program));
  return found;
}

const all = [...files("modules"), ...files("app"), ...files("src")].map((name) => ({ name: relative(root, join(root, name)), text: readFileSync(join(root, name), "utf8") }));

test("every dialog and menu made by hand tells back that it is open", () => {
  const missing: string[] = [];
  const used = new Set<string>();
  for (const { name, text } of all) {
    const lines = name.endsWith(".tsx") && /role=|<Popover\.Popup/.test(text) ? jsxLayers(text) : [];
    // Built with the DOM's own means (the editor's node views).
    for (const m of text.matchAll(/setAttribute\("role", "(?:dialog|menu|alertdialog)"\)/g)) lines.push(text.slice(0, m.index).split("\n").length);
    if (!lines.length || REGISTERS.test(text)) continue;
    if (name in EXEMPT) used.add(name);
    else missing.push(...lines.map((line) => `${name}:${line}`));
  }
  assert.deepEqual(missing, [], "call useBackLayer(open, close) (modules/ui/ui/use-back-layer.ts), or make it a Modal");
  assert.deepEqual(Object.keys(EXEMPT).filter((name) => !used.has(name)), [], "no longer needed in EXEMPT");
});

test("what closes on a press elsewhere and on Escape closes on back too", () => {
  // No layer to go back from: a drag, a field, or a mode of the page.
  const NOT_A_LAYER = {
    "modules/editor-kit/ui/block-captions-view.ts": "the caret leaves a caption",
    "modules/comments/ui/comment-margin.tsx": "the comment beside its text, in the page",
    "modules/databases/ui/database-toolbar.tsx": "the search field folds",
    "modules/documents/ui/document-block-controls.tsx": "drags and chosen blocks",
    "modules/documents/ui/document-outline.tsx": "the outline beside the text",
    "modules/app-shell/ui/frame-tabs.tsx": "drags and the field of a new name",
    "modules/notebooks/ui/ink/draw-block-editor.tsx": "drawing inside the page ends",
    "modules/ui/ui/menu-sheet-chrome.tsx": "the drag of a Radix menu's sheet",
    "modules/notebooks/ui/notebook-audio.tsx": "a long press on a stroke and the mode to seek by strokes (its menu: ink/ink-menu.tsx)",
    "modules/office/ui/sheet/typing.ts": "typing in a cell",
    "modules/pdf/ui/pdf-panel.tsx": "choosing a region of the PDF",
    "modules/ui/ui/pointer-drag.ts": "a drag",
    "modules/ui/ui/escape-layers.ts": "the Escape and press helpers of the Base UI parts, no layer of its own",
    "modules/document-model/tabs-view.ts": "drags and the field of a tab's name (its menu: modules/documents/ui/tabs-tools.tsx)",
    "modules/document-model/toggle-view.ts": "the field of a title",
  } satisfies Record<string, string>;
  const missing = all
    .filter(({ text }) => /addEventListener\(\s*"(pointerdown|mousedown)"/.test(text) && text.includes('"Escape"') && !REGISTERS.test(text))
    .map(({ name }) => name)
    .filter((name) => !(name in EXEMPT) && !(name in NOT_A_LAYER));
  assert.deepEqual(missing, []);
});

test("the options of every whiteboard tool close on back and lie over the title card", () => {
  // They are groups, not menus: the search above does not find them.
  const board = readFileSync(join(root, "modules/whiteboards/ui/whiteboard.tsx"), "utf8");
  assert.match(board, /useBackLayer\(menuFor === tool && TOOL_MENUS\.has\(tool\) && !figureMenuOpen, \(\) => setMenuFor\(null\)\)/);
  const layer = (file: string, selector: string) => {
    const css = readFileSync(join(root, file), "utf8");
    const at = css.indexOf(`\n${selector} {\n  position: absolute;`);
    assert.ok(at >= 0, selector);
    return Number(/z-index: (\d+)/.exec(css.slice(at, css.indexOf("}", at)))![1]);
  };
  assert.ok(layer("app/globals.css", ".wb-shape-menu") > layer("app/whiteboard-title-card.css", ".wb-title-card"));
});
