import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Identity } from "../modules/shared/types";
import type { SqlMessage, SqlRequest } from "./helpers/sql-instance";
import { createdResult } from "./helpers/created-result";
import { beforeStatements } from "./helpers/statement-hook";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-roles-kept-"));
const { id, run, one, transaction } = await import("../modules/platform/db");
const { bootstrap, command } = await import("../modules/api/api");
const { navigationTreeOf } = await import("../modules/api/navigation");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { RightsChangedError, isGuest, memberRole, requirePage, withSteadyRights, workspaceRoles } = await import("../modules/workspaces/permissions");
const { drainSearchIndex, searchWorkspace } = await import("../modules/search/search-index");
const { VersionedCache } = await import("../modules/platform/cache-versions");
const { keepUntil, memoized, withOwnReadMemo, withReadMemo, withTrackedReads } = await import("../modules/platform/read-memo");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}-${uid}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await user("owner");
const wid = await createWorkspace(owner.id, "Kept roles");
const space = (await bootstrap(owner, wid)).spaces[0].id;
const page = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: "Plan", kind: "document" })).id;
async function member(name: string) {
  const who = await user(name);
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, who.id, "editor");
  return who;
}
const removal = (who: Identity): SqlRequest["statements"][number] => ["DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, who.id];
const version = async () => (await one<{ version: number }>("SELECT version FROM cache_versions WHERE name='roles'"))?.version;

const holder: typeof globalThis & { flowplanRoles?: InstanceType<typeof VersionedCache<unknown>> } = globalThis;
function keptRoles() {
  assert.ok(holder.flowplanRoles instanceof VersionedCache);
  return holder.flowplanRoles;
}

const other = spawn(process.execPath, ["--import", "tsx", "tests/helpers/sql-instance.ts"], { env: process.env, stdio: ["pipe", "pipe", "inherit"] });
const answers = createInterface({ input: other.stdout })[Symbol.asyncIterator]();
async function answer() {
  const next = await answers.next();
  assert.ok(!next.done, "the other process ended");
  const message: SqlMessage = JSON.parse(next.value);
  assert.equal(message.error, undefined);
}
await answer();
async function elsewhere(...statements: SqlRequest["statements"]) {
  other.stdin.write(`${JSON.stringify({ statements })}\n`);
  await answer();
}

let beforeStatement: ((sql: string) => Promise<void>) | null = null;
const unhook = beforeStatements(async (sql) => await beforeStatement?.(sql));
after(() => {
  unhook();
  other.stdin.end();
});
function onceBefore(text: string, change: () => Promise<void>) {
  beforeStatement = async (sql) => {
    if (!sql.includes(text)) return;
    beforeStatement = null;
    await change();
  };
}
const refused = async (who: Identity) => {
  for (const write of [false, true]) await assert.rejects(withReadMemo(async () => await requirePage(who, page, write)), { status: 403 });
};

test("a member removed by another process within a request is refused by every later request", async () => {
  const who = await member("removed");
  let removed: Awaited<ReturnType<typeof version>>;
  onceBefore("cache_versions", async () => {
    await elsewhere(removal(who));
    removed = await version();
  });
  const { roles } = await withReadMemo(async () => {
    assert.equal(await memberRole(who, wid), "editor");
    return await workspaceRoles(who, wid);
  });
  assert.equal(beforeStatement, null, "removed between the remembered membership and the roles");
  await refused(who);
  assert.equal(await version(), removed);
  assert.equal(roles.get(page), null);
});

test("a member removed by another process while the request waits is refused by every later request", async () => {
  const who = await member("removed later");
  await withReadMemo(async () => {
    assert.ok(await requirePage(who, page, true));
    await memberRole(who, wid);
  });
  await withReadMemo(async () => {
    await memberRole(who, wid);
    await elsewhere(removal(who));
    await workspaceRoles(who, wid);
  });
  await refused(who);
});

test("someone made a guest by another process while the navigation is read never gets the old tree", async () => {
  const who = await member("guest");
  const listed = (tree: Awaited<ReturnType<typeof navigationTreeOf>>) => {
    const i = tree.stored.findIndex((p) => p.id === page);
    return (tree.listed[i >> 3] & (1 << (i & 7))) !== 0;
  };
  assert.ok(listed(await withReadMemo(async () => await navigationTreeOf(who, wid))));
  let versions = 0;
  beforeStatement = async (sql) => {
    if (!sql.includes("cache_versions") || ++versions < 2) return;
    beforeStatement = null;
    await elsewhere(["INSERT INTO workspace_guests(workspace_id,user_id) VALUES(?,?)", wid, who.id]);
  };
  const tree = await withReadMemo(async () => await navigationTreeOf(who, wid));
  assert.equal(beforeStatement, null, "changed after the guest flag was read");
  assert.ok(!listed(tree));
  assert.ok(!listed(await withReadMemo(async () => await navigationTreeOf(who, wid))));
  await refused(who);
});

async function guestOf(name: string) {
  const who = await member(name);
  await run("INSERT INTO workspace_guests(workspace_id,user_id) VALUES(?,?)", wid, who.id);
  return who;
}
const guestRemoval = (who: Identity): SqlRequest["statements"] => [["DELETE FROM workspace_guests WHERE workspace_id=? AND user_id=?", wid, who.id], removal(who)];

test("a guest removed between the reads of one computation never gets the team's pages", async () => {
  const who = await guestOf("removed guest");
  const { roles } = await withReadMemo(async () => {
    assert.equal(await isGuest(who, wid), true);
    onceBefore("workspace_guests", async () => await elsewhere(...guestRemoval(who)));
    return await workspaceRoles(who, wid);
  });
  assert.equal(beforeStatement, null, "removed after the membership was read");
  assert.equal(roles.get(page), null);
  await refused(who);
});

test("a search by a guest removed while it runs never finds the team's pages", async () => {
  const who = await guestOf("searching guest");
  await drainSearchIndex();
  const found = async (person: Identity) => (await withReadMemo(async () => await searchWorkspace(person, wid, "Plan"))).map((hit) => hit.id);
  assert.ok((await found(owner)).includes(page));
  assert.deepEqual(await found(who), []);
  keptRoles().clear();
  const ids = await withReadMemo(async () => {
    assert.equal(await isGuest(who, wid), true);
    onceBefore("workspace_guests", async () => await elsewhere(...guestRemoval(who)));
    return (await searchWorkspace(who, wid, "Plan")).map((hit) => hit.id);
  });
  assert.equal(beforeStatement, null, "removed while the search ran");
  assert.deepEqual(ids, []);
});

test("one change of rights while the roles are computed: computed again, answered and kept", async () => {
  const who = await member("moving"),
    leaving = await member("leaving");
  keptRoles().clear();
  onceBefore("workspace_guests", async () => await elsewhere(removal(leaving)));
  await withReadMemo(async () => assert.equal((await workspaceRoles(who, wid)).roles.get(page), "editor"));
  assert.equal(beforeStatement, null, "changed while the roles were computed");
  assert.equal(keptRoles().size, 1);
  let computed = 0;
  beforeStatement = async (sql) => {
    if (sql.includes("workspace_guests")) computed++;
  };
  await withReadMemo(async () => await workspaceRoles(who, wid));
  beforeStatement = null;
  assert.equal(computed, 0);
});

test("a change of rights in every computation ends in a retryable error and keeps nothing", async () => {
  const who = await member("never steady"),
    changing = await member("changing");
  keptRoles().clear();
  let computed = 0;
  beforeStatement = async (sql) => {
    if (!sql.includes("workspace_guests")) return;
    computed++;
    await elsewhere(["UPDATE members SET role=role WHERE workspace_id=? AND user_id=?", wid, changing.id]);
  };
  try {
    await assert.rejects(withReadMemo(async () => await workspaceRoles(who, wid)), RightsChangedError);
    assert.equal(computed, 3);
    assert.equal(keptRoles().size, 0);
    await assert.rejects(workspaceRoles(who, wid), RightsChangedError);
    assert.equal(computed, 6);
    await assert.rejects(withReadMemo(async () => await withSteadyRights(async () => await workspaceRoles(who, wid))), RightsChangedError);
    assert.equal(computed, 15);
    assert.equal(keptRoles().size, 0);
  } finally {
    beforeStatement = null;
  }
  assert.ok(await withReadMemo(async () => await requirePage(who, page, true)));
});

test("roles of a transaction that rolls back are never kept", async () => {
  const who = await member("rolled back");
  keptRoles().clear();
  const undone = new Error("rolled back");
  await withReadMemo(async () => {
    assert.equal(await memberRole(who, wid), "editor");
    await assert.rejects(
      transaction(async () => {
        await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, who.id);
        assert.equal((await workspaceRoles(who, wid)).roles.get(page), null);
        throw undone;
      }),
      undone,
    );
    assert.equal(keptRoles().size, 0);
    assert.equal((await workspaceRoles(who, wid)).roles.get(page), "editor");
  });
  assert.ok(await withReadMemo(async () => await requirePage(who, page, true)));
});

test("a memo of its own keeps the rules of the scope around it", async () => {
  let calls = 0;
  const twice = async () => [await memoized("probe", () => ++calls), await memoized("probe", () => ++calls)];
  assert.deepEqual(await withOwnReadMemo(async () => await withOwnReadMemo(twice), false), [1, 2]);
  assert.deepEqual(await withReadMemo(async () => await withOwnReadMemo(twice)), [3, 3]);

  const who = await member("tracked");
  keptRoles().clear();
  const { tables, until } = await withTrackedReads(async () => {
    await workspaceRoles(who, wid);
    await withOwnReadMemo(async () => keepUntil(42));
    assert.equal(await isGuest(who, wid), false);
  });
  assert.equal(until, 42);
  if (tables.size) for (const table of ["members", "workspace_guests", "grants", "spaces", "pages", "cache_versions"]) assert.ok(tables.has(table), table);
});
