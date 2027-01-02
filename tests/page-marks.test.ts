// Lock and key behind a page's title (#1880, modules/ui/ui/page-marks.tsx): one
// component for the page tree, the favourites, the document list and the
// start page's widgets, with the same names everywhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleProvider } from "../modules/i18n/ui/i18n";
import { PageMarks } from "../modules/ui/ui/page-marks";
import type { HomeEnv, WidgetResult } from "../modules/home/ui/widgets";
import { makeWidget, type HomeWidget, type WidgetConfig } from "../modules/shared/home-layout-schema";
import type { Page } from "../modules/shared/types";

// The widgets import their style sheets.
registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)) });
const { HomeEnvContext, WidgetBody } = await import("../modules/home/ui/widgets");

const LOCK = /role="img" aria-label="Read-only"/g;
const KEY = /role="img" aria-label="Protected with password"/g;
const idOf = (name: string) => `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padEnd(12, "0")}`;
const page = (name: string, extra: Partial<Page> = {}): Page => ({
  id: idOf(name), workspace_id: "w", space_id: "s", parent_id: null, title: `Page ${name}`, kind: "document", icon: "file", cover: "", font: "", full_width: 0, locked: 0, protected_at: null,
  public_token: null, deleted_at: null, created_by: "u", position: 0, updated_at: "2026-03-01 10:00:00", ...extra,
});
const pages = [page("open"), page("locked", { locked: 1 }), page("secret", { protected_at: "2026-03-01 10:00:00" }), page("both", { locked: 1, protected_at: "2026-03-01 10:00:00" })];
const english = (children: ReturnType<typeof createElement>) => {
  const props = { locale: "en" as const, children };
  return renderToStaticMarkup(createElement(LocaleProvider, props));
};
const unused = () => assert.fail("not while drawing");
function widget<K extends HomeWidget["kind"]>(kind: K, config: Partial<WidgetConfig<K>>, result?: WidgetResult) {
  const env: HomeEnv = {
    dataError: null,
    boot: {
      workspace: { id: "w", name: "Test", icon: "", role: "owner" },
      user: { id: "u", name: "Test", email: "", groups: [], disabled: 0, created_at: "", isAdmin: false },
      members: [], workspaces: [], spaces: [], pages, favorites: pages.map((p) => p.id), favoriteRows: [], recentVisits: pages.map((p) => ({ pageId: p.id, seenAt: 1 })), notifications: [],
    },
    pages,
    clock: 2,
    today: "2026-03-01",
    locale: "en",
    canCreate: false,
    editing: false,
    data: { w: result },
    openPage: unused, addPage: unused, openCapture: unused, go: unused, mutate: async () => unused(), notify: unused, notifyError: unused, action: async () => unused(), reload: unused, saveNote: unused, saveConfig: unused,
  };
  return english(createElement(HomeEnvContext.Provider, { value: env }, createElement(WidgetBody, { widget: makeWidget(kind, "w", config, "m") })));
}
const marks = (html: string) => [(html.match(LOCK) ?? []).length, (html.match(KEY) ?? []).length];

test("the marks: a lock for read-only, a key for protected, nothing else; named and with a tooltip", () => {
  assert.equal(english(createElement(PageMarks, { page: pages[0] })), "");
  assert.equal(english(createElement(PageMarks, { page: undefined })), "");
  assert.deepEqual(marks(english(createElement(PageMarks, { page: pages[1] }))), [1, 0]);
  assert.deepEqual(marks(english(createElement(PageMarks, { page: pages[2] }))), [0, 1]);
  const both = english(createElement(PageMarks, { page: pages[3] }));
  assert.deepEqual(marks(both), [1, 1]);
  assert.match(both, /<title>Read-only<\/title>/);
});

test("every widget that names pages shows them; an ordinary page's row stays as it was", () => {
  for (const style of ["cards", "row", "list"] as const)
    for (const mode of ["edited", "viewed"] as const) assert.deepEqual(marks(widget("recent", { mode, style, max: 12 })), [2, 2], `${style} ${mode}`);
  assert.deepEqual(marks(widget("favorites", { max: 10 })), [2, 2]);
  const list = widget("pages", {});
  assert.deepEqual(marks(list), [2, 2]);
  assert.ok(list.includes("<strong>Page open</strong>"));
  // The title and the marks side by side: the title is what gives way.
  assert.match(list, /<strong><span class="home-marked"><span>Page locked<\/span><svg/);
  const items = pages.map((p) => ({ id: p.id, title: p.title, icon: "file", kind: "document", url: `/#page=${p.id}` }));
  assert.deepEqual(marks(widget("pinned", { pageId: idOf("locked"), preview: true }, { id: "w", kind: "pinned", ok: true, data: { id: idOf("locked"), kind: "document", icon: "file", items } })), [3, 2], "the heading and the sub-pages");
  assert.deepEqual(marks(widget("database", { pageId: idOf("secret"), style: "list" }, { id: "w", kind: "database", ok: true, data: { title: "Page secret", items: [], url: `/#page=${idOf("secret")}` } })), [0, 1]);
  assert.deepEqual(marks(widget("journal", {}, { id: "w", kind: "journal", ok: true, data: { journal: { id: idOf("locked"), name: "Diary", excerpt: "", today: "", written: false, streak: 0, canWrite: false } } })), [1, 0]);
  const activity = [...pages.map((p) => ({ type: "page" as const, pageId: p.id, title: p.title })), { type: "record" as const, pageId: idOf("locked"), rowId: "r", title: "Record", page: "Page locked" }];
  assert.deepEqual(marks(widget("activity", {}, { id: "w", kind: "activity", ok: true, data: { items: activity.map((a) => ({ ...a, icon: "file", by: "Kim", mine: false, at: 1 })) } })), [2, 2], "a record has none");
  assert.deepEqual(marks(widget("study", {}, { id: "w", kind: "study", ok: true, data: { due: 0, more: 0, streak: 0, decks: [{ pageId: idOf("both"), title: "Deck", icon: "file", new: 0, learning: 0, review: 0 }] } })), [1, 1]);
});

test("tree, favourites and document list use the same component, and the mark never shrinks", () => {
  for (const file of ["page-tree-row", "sidebar/favorites-section", "sidebar/recents-section", "document-list"])
    assert.ok(readFileSync(`modules/app-shell/ui/${file}.tsx`, "utf8").includes("<PageMarks page={p} />"), file);
  const css = readFileSync("app/globals.css", "utf8");
  assert.match(css, /svg\.page-mark \{\s*flex: none;/);
  assert.match(css, /\.home-marked > span \{\s*min-width: 0;\s*overflow: hidden;\s*text-overflow: ellipsis;/);
});
