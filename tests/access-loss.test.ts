import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Window } from "happy-dom";
import { act, createElement as h, useCallback, useState, type ReactElement } from "react";
import type { CollectionInfo } from "../modules/shared/collections-types";
import type { JsonValue } from "../modules/shared/json-value";
import type { Bootstrap, Page, Space } from "../modules/shared/types";

const TAG = "11111111-1111-4111-8111-111111111111",
  TITLE = "Gehalt 2030";
const win = new Window({ url: `https://flowplan.test/#tags/${TAG}` });
type Request = { url: string; signal?: AbortSignal | null; answer: (body: JsonValue, status?: number) => void };
const requests: Request[] = [];
const ask = (url: string, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    requests.push({ url, signal: init?.signal, answer: (body, status = 200) => resolve(Response.json(body, { status })) });
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
  });
const browser = {
  window: win, document: win.document, location: win.location, navigator: win.navigator, localStorage: win.localStorage, sessionStorage: win.sessionStorage,
  HTMLElement: win.HTMLElement, Element: win.Element, Node: win.Node, Event: win.Event, CustomEvent: win.CustomEvent, MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win), fetch: ask, IS_REACT_ACT_ENVIRONMENT: true,
};
for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const hooks = registerHooks({
  load: (url, context, next) => (url.endsWith(".css") ? { shortCircuit: true, format: "module", source: "" } : next(url, context)),
});
after(async () => {
  hooks.deregister();
  await win.happyDOM.close();
});

const { createRoot } = await import("react-dom/client");
const { CollectionView } = await import("../modules/search/ui/collection-view");
const { TagView } = await import("../modules/documents/ui/tag-view");
const { useWidgetLoads } = await import("../modules/home/ui/use-widget-loads");

const page = (id: string, space = "team"): Page => ({
  id, workspace_id: "w", space_id: space, parent_id: null, title: id, icon: "", cover: "", kind: "database", position: 0, deleted_at: null, created_by: "o",
  updated_at: "2030-01-01 00:00:00", locked: 0, public_token: null, full_width: 0, font: "",
});
const space = (id: string): Space => ({ id, workspace_id: "w", name: id, icon: "", visibility: "team", owner_id: "o" });
const workspace: Bootstrap["workspace"] = { id: "w", name: "Team", icon: "", role: "owner" };
const collection: CollectionInfo = { id: "c", name: "Alle", icon: "", query: "x", shared: false, mine: true, canEdit: true, ownerName: "u" };
const first: Bootstrap = {
  user: { id: "u", name: "u", email: "u@example.com", disabled: 0, created_at: "", isAdmin: true, groups: [] },
  workspace, workspaces: [workspace], pages: [page("salaries"), page("other")], spaces: [space("team"), space("second")], favorites: [], members: [], notifications: [],
  taxonomy: { tags: [{ id: TAG, name: "Lohn", color: "gray", icon: "", position: 0 }], properties: [], links: {}, manage: true, createTags: true },
  collections: [collection],
  accessVersion: "0:1",
};
const noop = () => {};

function Widget({ boot }: { boot: Bootstrap }) {
  const [title, setTitle] = useState("");
  const load = useCallback(async (signal: AbortSignal) => {
    const answer = await fetch("/api/home/data", { signal });
    if (!answer.ok) throw new Error("failed");
    return (await answer.json()).title;
  }, []);
  useWidgetLoads<string>({ boot, load, delay: 0, onSuccess: setTitle, onError: noop });
  return h("p", null, title);
}
const views: { name: string; view: (boot: Bootstrap) => ReactElement; answer: JsonValue }[] = [
  {
    name: "a collection",
    view: (boot) => h(CollectionView, { boot, collectionId: "c", onOpen: noop, onEdit: noop, onDuplicate: noop, onDelete: noop }),
    answer: {
      collection, total: 1, truncated: false, nextOffset: null, encryptedLeftOut: false,
      items: [{ pageId: "salaries", rowId: "r", type: "record", title: TITLE, icon: "", spaceId: "team", database: "salaries", tags: [], createdAt: null, updatedAt: null, createdBy: null, creatorName: "" }],
    },
  },
  {
    name: "a tag",
    view: (boot) => h(TagView, { boot, pages: boot.pages, onOpen: noop }),
    answer: {
      tags: [{ id: TAG, records: 1 }],
      records: [{ page_id: "salaries", row_id: "r", title: TITLE, icon: "", database: "salaries", space_id: "team", updated_at: "2030-01-01 00:00:00", tags: [TAG] }],
    },
  },
  { name: "the start page", view: (boot) => h(Widget, { boot }), answer: { title: TITLE } },
];

async function opened(view: (boot: Bootstrap) => ReactElement) {
  requests.length = 0;
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const settle = async () => {
    for (let i = 0; i < 40; i++) await act(async () => await setImmediate());
  };
  const show = async (boot: Bootstrap) => {
    await act(async () => root.render(view(boot)));
    await settle();
  };
  const answer = async (request: Request, body: JsonValue, status?: number) => {
    request.answer(body, status);
    await settle();
  };
  await show(first);
  requests.splice(0, requests.length - 1);
  return {
    host, show, answer,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

const losses = {
  "a database is gone": { pages: [page("other")] },
  "a database is in another space": { pages: [page("salaries", "second"), page("other")] },
  "a space is gone": { spaces: [space("team")] },
  "the person is a guest now": { workspace: { ...workspace, role: "editor", guest: 1 } },
  "the person is no administrator any more": { user: { ...first.user, isAdmin: false } },
  "the rights of a record changed": { accessVersion: "0:2" },
} satisfies Record<string, Partial<Bootstrap>>;
for (const { name, view, answer } of views) {
  for (const [loss, now] of Object.entries(losses))
    test(`${name}: an answer from before does not show when ${loss}, also when the next one fails`, async () => {
      const tab = await opened(view);
      try {
        const [before] = requests;
        await tab.show({ ...first, ...now });
        await tab.answer(before, answer);
        assert.ok(!tab.host.textContent.includes(TITLE), "the answer from before");
        assert.deepEqual([requests.length, before.signal?.aborted], [2, true]);
        await tab.answer(requests[1], { error: "no" }, 500);
        assert.ok(!tab.host.textContent.includes(TITLE), "after the failure");
      } finally {
        await tab.close();
      }
    });
  test(`${name}: workspace data that takes nothing away does not stop the reading`, async () => {
    const tab = await opened(view);
    try {
      const [reading] = requests;
      await tab.show({ ...first, taxonomy: { ...first.taxonomy! }, pages: [{ ...page("salaries"), title: "Renamed" }, page("other"), page("new")] });
      await tab.show({ ...first, taxonomy: { ...first.taxonomy! }, pages: [...first.pages, page("new")], spaces: [...first.spaces, space("third")] });
      assert.deepEqual([requests.length, reading.signal?.aborted], [1, false]);
      await tab.answer(reading, answer);
      assert.ok(tab.host.textContent.includes(TITLE));
    } finally {
      await tab.close();
    }
  });
}
