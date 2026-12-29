import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { Worker } from "node:worker_threads";
import type { Identity, Page } from "../modules/shared/types";
import type { SqlMessage, SqlRequest } from "./helpers/sql-instance";
import type { ThreadMessage } from "./helpers/search-thread";
import { createdResult } from "./helpers/created-result";
import { beforeStatements } from "./helpers/statement-hook";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-roles-kept-"));
const { id, run, one, transaction } = await import("../modules/platform/db");
const { bootstrap, command } = await import("../modules/api/api");
const { navigationTreeOf } = await import("../modules/api/navigation");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { isGuest, memberRole, requirePage, workspaceRoles } = await import("../modules/workspaces/permissions");
const { bootstrapResponse, sidebarPages, withKeptParts } = await import("../modules/workspaces/bootstrap-pages");
const { VersionedCache } = await import("../modules/platform/cache-versions");
const { withReadMemo } = await import("../modules/platform/read-memo");
const { drainSearchIndex, searchWorkspace } = await import("../modules/search/search-index");
const { libraryPages } = await import("../modules/documents/library-pages");
const { expandQueryBlocks } = await import("../modules/documents/query-block-export");
const { buildWeeklyDigest } = await import("../modules/notifications/weekly-digest");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}-${uid}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await user("owner");
const wid = await createWorkspace(owner.id, "Kept roles");
const space = (await bootstrap(owner, wid)).spaces[0].id;
await run("UPDATE spaces SET library=1 WHERE id=?", space);
const page = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: "Plan", kind: "document" })).id;
const hidden = id();
await run("INSERT INTO spaces(id,workspace_id,name,visibility,owner_id) VALUES(?,?,?,?,?)", hidden, wid, "Privat", "private", owner.id);
async function teamPage(place = space) {
  const pid = id();
  await run("INSERT INTO pages(id,workspace_id,space_id,title,kind,position) VALUES(?,?,?,?,?,?)", pid, wid, place, "Team", "document", 5);
  return pid;
}
async function member(name: string) {
  const who = await user(name);
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, who.id, "editor");
  return who;
}
async function guestOf(name: string, shared: string) {
  const who = await member(name);
  await run("INSERT INTO workspace_guests(workspace_id,user_id) VALUES(?,?)", wid, who.id);
  await run("INSERT INTO grants(resource_id,user_id,group_id,role,resource_kind,workspace_id) VALUES(?,?,?,?,?,?)", shared, who.id, "", "editor", "page", wid);
  return who;
}
type Statement = SqlRequest["statements"][number];
const removal = (who: Identity): Statement[] => [
  ["DELETE FROM workspace_guests WHERE workspace_id=? AND user_id=?", wid, who.id],
  ["DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, who.id],
];
const guestFlag = (who: Identity): Statement => ["INSERT INTO workspace_guests(workspace_id,user_id) VALUES(?,?)", wid, who.id];
const version = async () => (await one<{ version: number }>("SELECT version FROM cache_versions WHERE name='roles'"))?.version;

const cacheNames = ["flowplanRoles", "flowplanPageLinks", "flowplanWorkspacePages", "flowplanPageLists", "flowplanReadablePages", "flowplanPageIndexes"] as const;
const caches: typeof globalThis & Partial<Record<(typeof cacheNames)[number], InstanceType<typeof VersionedCache>>> = globalThis;
function cache(name: (typeof cacheNames)[number]) {
  const found = caches[name];
  assert.ok(found instanceof VersionedCache, name);
  return found;
}
const forget = () => cacheNames.forEach((name) => cache(name).clear());

const other = spawn(process.execPath, ["--import", "tsx", "tests/helpers/sql-instance.ts"], { env: process.env, stdio: ["pipe", "pipe", "inherit"] });
const answers = createInterface({ input: other.stdout })[Symbol.asyncIterator]();
async function answer() {
  const next = await answers.next();
  assert.ok(!next.done, "the other process ended");
  const message: SqlMessage = JSON.parse(next.value);
  assert.equal(message.error, undefined);
}
await answer();
async function elsewhere(...statements: Statement[]) {
  other.stdin.write(`${JSON.stringify({ statements })}\n`);
  await answer();
}

let beforeStatement: ((sql: string) => Promise<void> | void) | null = null;
const unhook = beforeStatements(async (sql) => await beforeStatement?.(sql));
after(() => {
  unhook();
  other.stdin.end();
});
function onceBefore(text: string, change: () => Promise<void>, from = 1) {
  let seen = 0;
  beforeStatement = async (sql) => {
    if (!sql.includes(text) || ++seen < from) return;
    beforeStatement = null;
    await change();
  };
}
const request = async <T>(fn: () => Promise<T>) => await withReadMemo(fn);
const refused = async (who: Identity, pageId = page) => {
  for (const write of [false, true]) await assert.rejects(request(async () => await requirePage(who, pageId, write)), { status: 403 });
};
const listed = async (who: Identity) => await request(async () => await sidebarPages(who, wid, await isGuest(who, wid)));
const ids = (list: { pages: readonly { id: string }[] }) => list.pages.map((p) => p.id);

test("a member removed by another process within a request is refused by every later request", async () => {
  const who = await member("removed");
  let removed: Awaited<ReturnType<typeof version>>;
  onceBefore("cache_versions", async () => {
    await elsewhere(...removal(who));
    removed = await version();
  });
  await request(async () => {
    await memberRole(who, wid);
    await workspaceRoles(who, wid);
  });
  assert.equal(beforeStatement, null, "removed between the remembered membership and the roles");
  await refused(who);
  assert.equal(await version(), removed);
});

test("a guest removed by another process within a request is refused by every later request", async () => {
  const shared = await teamPage();
  const who = await guestOf("removed guest", shared);
  await request(async () => {
    await memberRole(who, wid);
    assert.equal(await isGuest(who, wid), true);
    await elsewhere(...removal(who));
    await workspaceRoles(who, wid);
  });
  await refused(who, shared);
  await refused(who);
});

test("a member made a guest by another process never gets the old tree or list later", async () => {
  const who = await member("made a guest");
  const inTree = (tree: Awaited<ReturnType<typeof navigationTreeOf>>) => {
    const i = tree.stored.findIndex((p) => p.id === page);
    return (tree.listed[i >> 3] & (1 << (i & 7))) !== 0;
  };
  assert.ok(inTree(await request(async () => await navigationTreeOf(who, wid))));
  onceBefore("cache_versions", async () => await elsewhere(guestFlag(who)), 2);
  assert.ok(!inTree(await request(async () => await navigationTreeOf(who, wid))));
  assert.equal(beforeStatement, null, "changed after the guest flag was read");
  assert.ok(!inTree(await request(async () => await navigationTreeOf(who, wid))));
  assert.ok(!ids(await listed(who)).includes(page));
  await refused(who);
});

test("a list answered from remembered rights never makes a later answer a 304", async () => {
  const who = await member("tagged");
  const respond = ({ pages, tag }: Awaited<ReturnType<typeof listed>>, etag?: string) =>
    bootstrapResponse(new Request("http://localhost/api/bootstrap", { headers: etag ? { "if-none-match": etag } : {} }), withKeptParts({ pages, members: [] }, { pages: tag }));
  const old = await request(async () => {
    await memberRole(who, wid);
    await isGuest(who, wid);
    await elsewhere(guestFlag(who));
    return await sidebarPages(who, wid, false);
  });
  assert.ok(ids(old).includes(page), "this request still answers with the rights it remembered");
  const etag = respond(old).headers.get("etag")!;
  const later = await request(async () => await sidebarPages(who, wid, false));
  assert.ok(!ids(later).includes(page));
  const response = respond(later, etag);
  assert.equal(response.status, 200);
  assert.equal(respond(await request(async () => await sidebarPages(who, wid, false)), response.headers.get("etag")!).status, 304);
});

test("a change at any moment of a request never leaves a wrong list for later requests", async () => {
  const kinds: ((who: Identity, moved: string) => Statement[])[] = [
    (_who, moved) => [["UPDATE pages SET space_id=? WHERE id=?", hidden, moved]],
    () => [["INSERT INTO pages(id,workspace_id,space_id,title,kind,position) VALUES(?,?,?,?,?,?)", id(), wid, space, "New", "document", 6]],
    () => [["INSERT INTO pages(id,workspace_id,space_id,title,kind,position) VALUES(?,?,?,?,?,?)", id(), wid, hidden, "New", "document", 6]],
    (who) => removal(who),
    (who) => [guestFlag(who)],
  ];
  const wrong: string[] = [];
  for (const [kind, change] of kinds.entries())
    for (let at = 1, reached = true; reached; at++)
      for (const [emptied, warm] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const who = await member("sweep"),
          moved = await teamPage();
        let seen = 0;
        reached = false;
        forget();
        if (warm) await listed(owner);
        beforeStatement = async () => {
          seen++;
          if (emptied && seen === at - 1) await run("UPDATE users SET name=name WHERE id=?", "");
          if (seen !== at) return;
          reached = true;
          await elsewhere(...change(who, moved));
        };
        const inside = await request(async () => {
          await memberRole(who, wid);
          await isGuest(who, wid);
          return [await sidebarPages(who, wid, false), await sidebarPages(who, wid, false)];
        });
        beforeStatement = null;
        const later = await request(async () => await sidebarPages(who, wid, false));
        const again = await request(async () => await sidebarPages(who, wid, false));
        forget();
        const right = await request(async () => await sidebarPages(who, wid, false));
        const same = (list: typeof right) => JSON.stringify(ids(list)) === JSON.stringify(ids(right));
        if (!same(later) || !same(again)) wrong.push(`kind ${kind}, statement ${at}, emptied ${emptied}, warm ${warm}: later list`);
        if (inside.some((list) => list.tag && list.tag.version === later.tag?.version && !same(list))) wrong.push(`kind ${kind}, statement ${at}, emptied ${emptied}, warm ${warm}: tag`);
        await run("DELETE FROM pages WHERE workspace_id=? AND title IN ('New','Team')", wid);
      }
  assert.deepEqual(wrong, []);
});

test("a page whose rights are looked up on their own is confirmed as well", async () => {
  const who = await member("fallback");
  const foreign = await createWorkspace(owner.id, "Elsewhere");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", foreign, who.id, "editor");
  const place = id(),
    stray = id();
  await run("INSERT INTO spaces(id,workspace_id,name,visibility,owner_id) VALUES(?,?,?,?,?)", place, foreign, "Fremd", "team", owner.id);
  await run("INSERT INTO pages(id,workspace_id,space_id,title,kind,position) VALUES(?,?,?,?,?,?)", stray, wid, place, "Stray", "document", 9);
  forget();
  await request(async () => {
    assert.ok(await requirePage(who, stray, true));
    await elsewhere(["UPDATE spaces SET visibility='private' WHERE id=?", place]);
    await workspaceRoles(who, wid);
  });
  await refused(who, stray);
  assert.ok(await request(async () => await requirePage(who, page, true)));
  await run("DELETE FROM pages WHERE id=?", stray);
});

test("a confirming read that fails costs only the keeping", async () => {
  const who = await member("failing");
  forget();
  let reads = 0;
  beforeStatement = (sql) => {
    if (sql.includes('from "members"') && ++reads === 2) throw new Error("connection lost");
  };
  const { roles } = await request(async () => await workspaceRoles(who, wid));
  beforeStatement = null;
  assert.equal(reads, 2, "the membership was read again");
  assert.equal(roles.get(page), "editor");
  assert.equal(cache("flowplanRoles").size, 0);
  await request(async () => await workspaceRoles(who, wid));
  assert.equal(cache("flowplanRoles").size, 1);
});

test("the library never shows the team's shelf to a guest removed while it is read", async () => {
  for (let at = 1, reached = true; reached; at++) {
    const who = await guestOf("reader", await teamPage(hidden));
    forget();
    let seen = 0,
      flag = false;
    reached = false;
    beforeStatement = async (sql) => {
      if (flag && ++seen === at) {
        reached = true;
        await elsewhere(...removal(who));
      }
      if (sql.includes("workspace_guests")) flag = true;
    };
    const shown = await request(async () => {
      await memberRole(who, wid);
      return await libraryPages(who, wid);
    });
    beforeStatement = null;
    assert.ok(!shown.spaces.some((shelf) => shelf.id === space), `removed before statement ${at}`);
  }
});

test("rights that change all the time never end in an error", async () => {
  const who = await member("busy"),
    changing = await member("changing");
  await drainSearchIndex();
  await run("INSERT INTO doc_tasks(id,page_id,idx,text,assignee,workspace_id,updated_at) VALUES(?,?,?,?,?,?,?)", id(), page, 0, "Angebot", who.id, wid, Date.now());
  const host = (await one<Page>("SELECT * FROM pages WHERE id=?", page))!;
  const block = JSON.stringify({ mode: "items", query: "Plan" }).replace(/"/g, "&quot;");
  forget();
  let changes = 0;
  beforeStatement = async () => {
    changes++;
    await elsewhere(["UPDATE members SET role=role WHERE workspace_id=? AND user_id=?", wid, changing.id]);
  };
  try {
    assert.equal((await request(async () => await workspaceRoles(who, wid))).roles.get(page), "editor");
    assert.ok((await request(async () => await searchWorkspace(who, wid, "Plan"))).some((hit) => hit.id === page));
    assert.deepEqual((await buildWeeklyDigest(who)).open.map((task) => task.text), ["Angebot"]);
    const html = await request(async () => await expandQueryBlocks(who, host, `<div data-query-block="${block}"></div>`));
    assert.match(html, new RegExp(`#page=${page}`));
  } finally {
    beforeStatement = null;
  }
  assert.ok(changes > 20);
});

test("with stable rights the second request answers from what is kept", async () => {
  const who = await member("stable");
  const counted = async <T>(fn: () => Promise<T>) => {
    const read: string[] = [];
    beforeStatement = (sql) => {
      read.push(sql);
    };
    await request(fn);
    beforeStatement = null;
    return read;
  };
  forget();
  const first = await listed(who);
  assert.ok(first.tag);
  assert.equal(cache("flowplanRoles").size, 1);
  const second = await listed(who);
  assert.equal(second.pages, first.pages);
  assert.equal(second.tag?.version, first.tag.version);
  assert.deepEqual((await counted(async () => await workspaceRoles(who, wid))).filter((sql) => !sql.includes("cache_versions")), []);
  cache("flowplanRoles").clear();
  assert.equal((await listed(who)).pages, first.pages);
  await run("UPDATE pages SET title='Plan 2' WHERE id=?", page);
  const bits = await counted(async () => await sidebarPages(who, wid, false));
  assert.ok(!bits.some((sql) => sql.includes("workspace_guests")), "the kept bits need no roles");
  await run("UPDATE pages SET title='Plan' WHERE id=?", page);
});

test("roles of a transaction that rolls back are never kept", async () => {
  const who = await member("rolled back");
  forget();
  const undone = new Error("rolled back");
  await request(async () => {
    assert.equal(await memberRole(who, wid), "editor");
    await assert.rejects(
      transaction(async () => {
        await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, who.id);
        assert.equal((await workspaceRoles(who, wid)).roles.get(page), null);
        throw undone;
      }),
      undone,
    );
    assert.equal(cache("flowplanRoles").size, 0);
    assert.equal((await workspaceRoles(who, wid)).roles.get(page), "editor");
  });
  assert.ok(await request(async () => await requirePage(who, page, true)));
});

test("one server process: a member removed while a worker thread searches finds nothing in its next search", async () => {
  const who = await member("searching in a thread");
  await drainSearchIndex();
  const thread = new Worker(new URL("./helpers/search-thread.ts", import.meta.url), { workerData: { flowplanDbReader: true, user: who, workspaceId: wid, query: "Plan" } });
  const said = async (): Promise<ThreadMessage> => (await once(thread, "message"))[0];
  assert.deepEqual(await said(), { waiting: true });
  for (const [sql, ...params] of removal(who)) await run(sql, ...params);
  const found = said();
  thread.postMessage("go");
  assert.deepEqual(await found, { found: [] });
  await once(thread, "exit");
});
