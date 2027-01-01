// Knowledge-base blocks (#807): the table of contents, the sub-page list,
// "recently updated" and the inline status badge. Their settings as they
// are stored in the document's HTML, cleaned the same way on the server
// (modules/document-model/document-server.ts) and in the browser. Client-safe.
//
//   <div data-toc-block="3"></div>              headings down to level 3
//   <div data-sub-pages='{"depth":2,…}'></div>  this page's sub-pages
//   <div data-recent-pages='{"scope":…}'></div> recently updated pages
//   <div data-recent-pages='{"list":"backlinks"}'></div> "Verlinkt von" of this page (#2011)
//   <div data-recent-pages='{"list":"mentions"}'></div>  its "Nicht verlinkte Erwähnungen"
//   <div data-library-nav='{"view":…}'></div> a shelf or book of the library (#1980)
//   <span data-status-badge="green">Done</span> an inline status badge
//
// The lists are worked out for whoever reads the page (modules/documents/page-blocks-server.ts);
// the stored HTML holds none of them.
//
// The two lists of #2011 are kinds of the "recently updated" block, not
// blocks of their own: an editor left open across the update knows the node
// and keeps it with its settings (it shows the pages changed last there),
// where it would delete an unknown one (modules/shared/document-format.ts).
import { z } from "zod";
import { PAGE_TAG_COLORS, type PageTagColor } from "./page-properties";

export const SUB_PAGE_SORTS = ["tree", "title", "updated"] as const;
export type SubPagesConfig = { depth: 1 | 2 | 3; sort: (typeof SUB_PAGE_SORTS)[number]; tag: string };
export const RECENT_SCOPES = ["space", "workspace"] as const;
export const RECENT_LIMITS = [5, 10, 20, 50] as const;
export const DISCOVERY_BLOCKS = ["backlinks", "mentions"] as const;
export type DiscoveryBlock = (typeof DISCOVERY_BLOCKS)[number];
export type RecentConfig = { scope: (typeof RECENT_SCOPES)[number]; limit: number; journal: boolean; list?: DiscoveryBlock };

const blockSettings = z.transform((raw) => {
  if (z.util.isObject(raw)) return raw;
  if (Array.isArray(raw)) return {};
  try {
    const value: z.JSONType = JSON.parse(String(raw || "{}"));
    return z.util.isObject(value) ? value : {};
  } catch {
    return {};
  }
});
const tagText = z.string().catch("");
const pick = <T extends string | number, V>(values: readonly T[], value: V, fallback: T): T => values.find((entry) => Object.is(entry, value)) ?? fallback;

export function subPagesConfig(raw: z.input<typeof blockSettings>): SubPagesConfig {
  const o = blockSettings.parse(raw);
  const depth = Number(o.depth);
  return {
    depth: depth === 2 || depth === 3 ? depth : 1,
    sort: pick(SUB_PAGE_SORTS, o.sort, "tree"),
    tag: tagText.parse(o.tag).trim().slice(0, 100),
  };
}
export const subPagesAttribute = (raw: z.input<typeof blockSettings>) => {
  const c = subPagesConfig(raw);
  return JSON.stringify(c.tag ? c : { depth: c.depth, sort: c.sort });
};

export function recentConfig(raw: z.input<typeof blockSettings>): RecentConfig {
  const o = blockSettings.parse(raw);
  const limit = Number(o.limit);
  return {
    scope: pick(RECENT_SCOPES, o.scope, "space"),
    limit: pick(RECENT_LIMITS, limit, 10),
    journal: o.journal === true,
    ...DISCOVERY_BLOCKS.some((v) => v === o.list) ? { list: DISCOVERY_BLOCKS.find((v) => v === o.list) } : {},
  };
}
export const recentAttribute = (raw: z.input<typeof blockSettings>) => {
  const c = recentConfig(raw);
  return JSON.stringify(c.list ? { list: c.list } : c);
};

// A shelf (a space shown as a library) or one of its books as navigation
// (#1980). A book is named by its page alone; without either it is the book
// the page itself is in. Displays: the contents as a list, or cards with covers.
export const LIBRARY_VIEWS = ["list", "covers"] as const;
export type LibraryNavConfig = { shelf?: string; book?: string; view: (typeof LIBRARY_VIEWS)[number] };
const uuid = (value: unknown) => (typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : "");
export function libraryNavConfig(raw: unknown): LibraryNavConfig {
  const o = blockSettings.parse(raw);
  const view = pick(LIBRARY_VIEWS, o.view, "list");
  const book = uuid(o.book),
    shelf = uuid(o.shelf);
  return book ? { book, view } : shelf ? { shelf, view } : { view };
}
export const libraryNavAttribute = (raw: unknown) => JSON.stringify(libraryNavConfig(raw));
// In a copy or an import: the copied book or shelf; others stay as they are.
export function remapLibraryNav(attrs: Record<string, string>, pages: ReadonlyMap<string, string>, spaces?: ReadonlyMap<string, string>) {
  if (!attrs["data-library-nav"]) return attrs;
  const { shelf, book, view } = libraryNavConfig(attrs["data-library-nav"]);
  attrs["data-library-nav"] = libraryNavAttribute({ view, book: book && (pages.get(book) ?? book), shelf: shelf && (spaces?.get(shelf) ?? shelf) });
  return attrs;
}

// The deepest heading level the table of contents lists (1–4, default 3).
export const tocLevel = (raw: string | number | null | undefined) => {
  const level = Number(raw);
  return level >= 1 && level <= 4 ? Math.floor(level) : 3;
};

// A status badge's colour: one of the option colours (modules/database-model/option-colors.ts).
export const STATUS_COLORS = PAGE_TAG_COLORS;
export const statusColor = (value: string | null | undefined): PageTagColor =>
  PAGE_TAG_COLORS.find((entry) => entry === value) ?? "gray";
export const statusText = (value: string | null | undefined) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
