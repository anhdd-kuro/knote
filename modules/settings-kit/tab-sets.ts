import type { z } from "zod";
// Tab sets (#1961, #1964): the open tabs kept under a name, to switch
// between, say, "Development" and "Design". A set holds what the device
// keeps of the open tabs (modules/settings-kit/frame-tabs.ts StoredLayout) – the views, their
// tabs in order, pinned tabs, tab groups, the active tab – but of each tab
// only the place it shows, not its history. Places are addresses
// (page=<id>), never titles. The pure part, for the browser
// (modules/app-shell/ui/tab-sets.tsx) and the server (modules/workspaces/tab-sets-server.ts).
import { placeOf, restore, serialize, splitOf, type Layout, type StoredLayout, type Tab } from "@/modules/settings-kit/frame-tabs";
import { isNode, type SplitTree } from "@/modules/shared/split-tree";

import type { TabSet } from "@/modules/shared/tab-store";
export type { TabSet };
// Per person and workspace.
export const MAX_TAB_SETS = 30;
export const MAX_TAB_SET_NAME = 60;
// A set as JSON; four views full of tabs with records take about 17,000.
export const MAX_TAB_SET_LENGTH = 24_000;
export const NO_TABS: StoredLayout = { v: 1, focused: 0, frames: [] };

export const tabSetLayout = (layout: Layout): StoredLayout =>
  serialize({ ...layout, frames: layout.frames.map((f) => ({ ...f, tabs: f.tabs.map((tab) => ({ ...tab, stack: [placeOf(tab)], index: 0 })) })) });

// A set checked: only places of the app that `valid` lets through; null
// when none is left.
export function cleanTabSet(value: z.JSONType | undefined, valid: (place: string) => boolean): StoredLayout | null {
  const layout = restore(value, valid);
  return layout && tabSetLayout(layout);
}

// Whether two layouts hold the same tabs: places, order, pinned, groups and
// how the views stand. Which tab is active, folded groups and the views'
// sizes are no loss when another set opens.
const arrangement = (tree: SplitTree): z.JSONType => isNode(tree) ? [tree.direction, tree.children.map(arrangement)] : tree;
const contents = (layout: Layout) =>
  JSON.stringify([
    arrangement(splitOf(layout)),
    layout.frames.map((f) => [
      f.tabs.map((tab) => [placeOf(tab), !!tab.pinned, (f.groups ?? []).findIndex((g) => g.id === tab.group)]),
      (f.groups ?? []).map((g) => [g.name, g.color]),
    ]),
  ]);
export const sameTabs = (a: Layout, b: Layout) => contents(a) === contents(b);
export const inSomeSet = (layout: Layout, sets: readonly TabSet[], valid: (place: string) => boolean) =>
  sets.some((set) => {
    const kept = restore(set.layout, valid);
    return !!kept && sameTabs(kept, layout);
  });

// The layout of a set in place of `now`. A tab whose place is open in the
// same view already stays that tab, with its history; in the other views the
// page then is not even mounted anew. Null when no place of it is left.
export function openTabSet(value: z.JSONType | undefined, valid: (place: string) => boolean, now: Layout): Layout | null {
  const next = restore(value, valid);
  if (!next) return null;
  return {
    ...next,
    frames: next.frames.map((f, i) => {
      const open: Tab[] = [...(now.frames[i]?.tabs ?? [])];
      let active = f.active;
      const tabs = f.tabs.map((tab) => {
        const at = open.findIndex((o) => placeOf(o) === placeOf(tab));
        if (at < 0) return tab;
        const [same] = open.splice(at, 1);
        if (tab.id === active) active = same.id;
        return { ...tab, id: same.id, stack: same.stack, index: same.index };
      });
      return { ...f, tabs, active };
    }),
  };
}
