import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Param } from "../modules/platform/db-driver/types";
import type { Field, Identity } from "../modules/shared/types";
import { onPostgres } from "./helpers/backend";
import { createdResult } from "./helpers/created-result";
import { sameHiddenFiles } from "./helpers/same-hidden-files";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-row-file-hidden-"));
const { run, id, transaction, database: driver } = await import("../modules/platform/db");
const { withReadMemo, withMemoAside, memoized } = await import("../modules/platform/read-memo");
const { dbContext } = await import("../modules/platform/db-driver/context");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap, database } = await import("../modules/api/api");
const { requirePage } = await import("../modules/workspaces/permissions");
const { fileHidden } = await import("../modules/files/file-containers");
const { readableFile } = await import("../modules/files/file-access");

async function account(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await account("owner"),
  editor = await account("editor"),
  helper = await account("helper"),
  grouped = await account("grouped"),
  viewer = await account("viewer");
const readers = [owner, editor, helper, grouped, viewer];
const wid = await createWorkspace(owner.id, "WS");
for (const [u, role] of [[editor, "editor"], [helper, "editor"], [grouped, "editor"], [viewer, "viewer"]] as const) await run("INSERT INTO members VALUES(?,?,?)", wid, u.id, role);
const team = id();
await run("INSERT INTO groups(id,workspace_id,name) VALUES(?,?,?)", team, wid, "Team");
await run("INSERT INTO group_members(group_id,user_id) VALUES(?,?)", team, grouped.id);
const space = (await bootstrap(owner, wid)).spaces[0].id;

const plain: Field[] = [
  { id: "title", name: "Name", type: "text" },
  { id: "att", name: "Files", type: "files" },
];
const restricted: Field[] = [
  ...plain,
  { id: "secret", name: "Secret", type: "files", access: { read: "owners", write: "owners" } },
  { id: "hr", name: "HR", type: "files", access: { read: { groups: [team] }, write: { groups: [team] } } },
];
async function newDatabase(title: string, fields: Field[]) {
  const pageId = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title, kind: "database" })).id;
  await command(owner, { action: "database.update", pageId, version: (await database(pageId)).version, fields, views: (await database(pageId)).views });
  return pageId;
}
async function upload(pageId: string, by: Identity | null, fid = id()) {
  await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES(?,?,?,?,?,?)", fid, pageId, "f.txt", "text/plain", 1, by?.id ?? null);
  return fid;
}
const url = (fid: string) => `/api/files/${fid}`;

type Where = "cells" | "secret" | "hr" | "html" | "content" | "icon" | "cover" | "comment" | "message" | "audio";
const wheres: Where[] = ["cells", "secret", "hr", "html", "content", "icon", "cover", "comment", "message", "audio"];
type Access = "inherit" | "readonly" | "private";
type Grant = { user?: Identity; group?: string };
async function record(pageId: string, by: Identity | null, access: Access, uses: [Where, string][], grants: Grant[] = []) {
  const rid = id();
  const of = (where: Where) => uses.filter(([w]) => w === where).map(([, fid]) => url(fid));
  const html = of("html").map((src) => `<p><img src="${src}"></p>`).join("");
  await run(
    "INSERT INTO rows(id,page_id,cells,position,created_by,access,content,icon,cover) VALUES(?,?,?,?,?,?,?,?,?)",
    rid, pageId, JSON.stringify({ title: "R", att: of("cells"), secret: of("secret"), hr: of("hr") }), 1, by?.id ?? null, access,
    of("content").join(" "), of("icon").join(" "), of("cover").join(" "),
  );
  for (const g of grants) await run("INSERT INTO row_grants(row_id,user_id,group_id,role) VALUES(?,?,?,?)", rid, g.user?.id ?? "", g.group ?? "", "viewer");
  if (html) await run("INSERT INTO row_documents(row_id,state,html,generation) VALUES(?,?,?,?)", rid, Buffer.from([0, 0]), html, id());
  for (const src of of("comment"))
    await run("INSERT INTO comments(id,page_id,row_id,author_id,body,rich_body) VALUES(?,?,?,?,?,?)", id(), pageId, rid, owner.id, "", JSON.stringify({ attrs: { attachments: [{ src }] } }));
  for (const src of of("message")) {
    const thread = id();
    await run("INSERT INTO inline_threads(id,page_id,row_id,author_id,anchor) VALUES(?,?,?,?,?)", thread, pageId, rid, owner.id, "{}");
    await run("INSERT INTO inline_messages(id,thread_id,author_id,author_name,body,rich_body) VALUES(?,?,?,?,?,?)", id(), thread, owner.id, "O", "", JSON.stringify({ attrs: { attachments: [{ src }] } }));
  }
  for (const [where, fid] of uses)
    if (where === "audio")
      await run(
        "INSERT INTO meetings(id,workspace_id,page_id,row_id,created_by,status,sessions,audio,created_at,updated_at) VALUES(?,?,?,?,?,'done','[]',?,?,?)",
        id(), wid, pageId, rid, owner.id, JSON.stringify([{ session: 1, track: "mixed", fileId: fid, mime: "audio/webm" }]), 1, 1,
      );
  return rid;
}
const trash = async (pageId: string, rowId: string) => await command(owner, { action: "row.delete", pageId, rowId });
const hiddenFor = async (u: Identity, pageId: string, fid: string) => await fileHidden(u, await requirePage(u, pageId), fid);

test("a file used in any place of a private record is hidden, live and in the trash", async () => {
  const pageId = await newDatabase("Places", plain);
  for (const where of wheres) {
    const secret = await upload(pageId, owner),
      open = await upload(pageId, owner);
    const rid = await record(pageId, owner, "private", [[where, secret]]);
    await record(pageId, owner, "inherit", [[where, open]]);
    assert.equal(await hiddenFor(viewer, pageId, secret), true, `${where}: hidden from the reader`);
    assert.equal(await hiddenFor(owner, pageId, secret), false, `${where}: not from its owner`);
    assert.equal(await hiddenFor(viewer, pageId, open), false, `${where}: a visible record's file is shown`);
    await record(pageId, editor, "inherit", [["cells", secret]]);
    assert.equal(await hiddenFor(editor, pageId, secret), true, `${where}: a reference does not open it`);
    await sameHiddenFiles(readers, pageId);
    await trash(pageId, rid);
    if (where !== "message") assert.equal(await hiddenFor(viewer, pageId, secret), true, `${where}: hidden in the trash`);
    await sameHiddenFiles(readers, pageId);
  }
});

test("a file of a property hidden from the person is hidden, wherever else it is used", async () => {
  const pageId = await newDatabase("Properties", restricted);
  const secret = await upload(pageId, owner),
    hr = await upload(pageId, owner),
    open = await upload(pageId, owner),
    both = await upload(pageId, owner);
  await record(pageId, owner, "inherit", [["secret", secret], ["hr", hr], ["cells", open], ["secret", both]]);
  await record(pageId, editor, "inherit", [["cells", secret], ["html", both]]);
  assert.equal(await hiddenFor(viewer, pageId, secret), true);
  assert.equal(await hiddenFor(grouped, pageId, secret), true);
  assert.equal(await hiddenFor(viewer, pageId, hr), true);
  assert.equal(await hiddenFor(grouped, pageId, hr), false);
  assert.equal(await hiddenFor(viewer, pageId, open), false);
  assert.equal(await hiddenFor(viewer, pageId, both), true);
  assert.equal(await hiddenFor(owner, pageId, both), false);
  await sameHiddenFiles(readers, pageId);
});

test("who uploaded a file used by a private and a visible record decides, as in the list", async () => {
  const pageId = await newDatabase("Uploaders", plain);
  const cases: [string, Identity | null, Grant[], boolean][] = [
    ["the private record's creator", owner, [], true],
    ["nobody known", null, [], true],
    ["a person with a grant", helper, [{ user: helper }], true],
    ["a member of a group with a grant", grouped, [{ group: team }], true],
    ["somebody unrelated", helper, [], false],
    ["the reader", viewer, [], false],
  ];
  for (const [name, by, grants, hidden] of cases) {
    const fid = await upload(pageId, by);
    await record(pageId, owner, "private", [["cells", fid]], grants);
    await record(pageId, editor, "inherit", [["cells", fid]]);
    assert.equal(await hiddenFor(viewer, pageId, fid), hidden, name);
  }
  const logo = await upload(pageId, owner);
  await run("INSERT INTO row_templates(id,page_id,name,cells,html,created_by) VALUES(?,?,?,?,?,?)", id(), pageId, "Logo", JSON.stringify({ att: [url(logo)] }), "", owner.id);
  await record(pageId, owner, "private", [["cells", logo]]);
  await record(pageId, owner, "inherit", [["cells", logo]]);
  assert.equal(await hiddenFor(viewer, pageId, logo), false, "a template's file");
  await sameHiddenFiles(readers, pageId);
});

test("an id that another file's id begins with is not taken for it", async () => {
  const pageId = await newDatabase("Prefix", plain);
  const short = await upload(pageId, owner);
  const long = await upload(pageId, owner, `${short}-more`);
  await record(pageId, owner, "private", wheres.map((w): [Where, string] => [w, long]));
  assert.equal(await hiddenFor(viewer, pageId, long), true);
  assert.equal(await hiddenFor(viewer, pageId, short), false);
  const shared = await upload(pageId, helper),
    sharedLong = await upload(pageId, helper, `${shared}-more`);
  for (let i = 0; i < 3; i++) await record(pageId, editor, "inherit", [["cells", sharedLong]]);
  await record(pageId, owner, "private", [["cells", shared]]);
  assert.equal(await hiddenFor(viewer, pageId, shared), true, "only the private record uses the shorter id");
  await record(pageId, editor, "inherit", [["comment", shared]]);
  assert.equal(await hiddenFor(viewer, pageId, shared), false, "found behind the uses of the longer id");
  await sameHiddenFiles(readers, pageId);
});

test("a file in the trash is hidden from everyone, a document's too", async () => {
  const pageId = await newDatabase("Trash", plain);
  const doc = createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: space, title: "Doc" })).id;
  for (const page of [pageId, doc]) {
    const fid = await upload(page, owner);
    assert.equal(await hiddenFor(owner, page, fid), false);
    await run("UPDATE files SET deleted_at=CURRENT_TIMESTAMP WHERE id=?", fid);
    assert.equal(await hiddenFor(owner, page, fid), true);
    await sameHiddenFiles(readers, page);
  }
});

for (const [name, fields] of [["without", plain], ["with", restricted]] as const)
  test(`random records ${name} hidden properties: the same answer for every file and reader`, async () => {
    let seed = 13;
    const next = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const pick = <T>(list: readonly T[]) => list[next(list.length)];
    const pageId = await newDatabase(`Random ${name}`, fields);
    const files: string[] = [];
    for (let i = 0; i < 60; i++) files.push(await upload(pageId, pick([...readers, null])));
    for (const fid of files.slice(0, 6))
      await run("INSERT INTO row_templates(id,page_id,name,cells,html,created_by) VALUES(?,?,?,?,?,?)", id(), pageId, "T", "{}", `<img src="${url(fid)}">`, pick(readers).id);
    for (let i = 0; i < 90; i++) {
      const uses = Array.from({ length: next(4) }, (): [Where, string] => [pick(wheres), pick(files)]);
      const grants = pick<Grant[]>([[], [], [{ user: pick(readers) }], [{ group: team }]]);
      const rid = await record(pageId, pick([...readers, null]), pick(["inherit", "readonly", "private", "private"]), uses, grants);
      if (!next(5)) await trash(pageId, rid);
    }
    await run("UPDATE files SET deleted_at=CURRENT_TIMESTAMP WHERE id=?", files[59]);
    const { hidden, shown } = await sameHiddenFiles(readers, pageId);
    assert.ok(hidden > 20 && shown > 20, `both answers occur: ${hidden} hidden, ${shown} shown`);
  });

test("a file used by more private records than a statement takes parameters is answered", async () => {
  const pageId = await newDatabase("Many", plain);
  const only = await upload(pageId, helper),
    granted = await upload(pageId, helper),
    shown = await upload(pageId, helper);
  const cells = JSON.stringify({ title: "R", att: [url(only), url(granted), url(shown)] });
  await run(
    `INSERT INTO rows(id,page_id,cells,position,created_by,access)
     WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${onPostgres ? 1000 : 33000})
     SELECT 'many-'||i,?,?,i,?,'private' FROM n`,
    pageId, cells, owner.id,
  );
  for (const fid of [granted, shown]) await record(pageId, editor, "inherit", [["cells", fid]]);
  assert.equal(await hiddenFor(viewer, pageId, only), true, "no visible record uses it");
  assert.equal(await hiddenFor(viewer, pageId, shown), false, "its uploader has no grant");
  await sameHiddenFiles([viewer], pageId);
  await record(pageId, owner, "private", [["cells", granted]], [{ user: helper }]);
  assert.equal(await hiddenFor(viewer, pageId, granted), true, "its uploader has a grant on one of them");
  await sameHiddenFiles([viewer], pageId);
});

test("a file of a record shared with more groups than a statement takes parameters is answered", async () => {
  const pageId = await newDatabase("Many groups", plain);
  const fid = await upload(pageId, grouped);
  const rid = await record(pageId, owner, "private", [["cells", fid]]);
  const many = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<${onPostgres ? 1000 : 33000})`;
  await run(`INSERT INTO groups(id,workspace_id,name) ${many} SELECT 'group-'||i,?,'Group '||i FROM n`, wid);
  await run(`INSERT INTO row_grants(row_id,user_id,group_id,role) ${many} SELECT ?,'','group-'||i,'viewer' FROM n`, rid);
  await record(pageId, editor, "inherit", [["cells", fid]]);
  assert.equal(await hiddenFor(viewer, pageId, fid), false, "its uploader is in none of them");
  await run("INSERT INTO group_members(group_id,user_id) VALUES('group-7',?)", grouped.id);
  assert.equal(await hiddenFor(viewer, pageId, fid), true, "its uploader is in one of them");
  await sameHiddenFiles([viewer], pageId);
});

test("a file moved between the places of a private record meanwhile is never shown", async () => {
  const pageId = await newDatabase("Moving", plain);
  const secret = await upload(pageId, owner);
  const rid = await record(pageId, owner, "private", [["cells", secret]]);
  await record(pageId, editor, "inherit", [["cells", secret]]);
  let moving = true;
  const asks = Array.from({ length: 4 }, async () => {
    const page = await requirePage(viewer, pageId);
    let asked = 0;
    while (moving || asked < 50) {
      assert.equal(await fileHidden(viewer, page, secret), true);
      asked++;
    }
    return asked;
  });
  const move = async () => {
    for (let i = 0; i < 60; i++)
      await transaction(async () => {
        const commented = i % 2 === 0;
        await run("UPDATE rows SET cells=? WHERE id=?", JSON.stringify({ title: "R", att: commented ? [] : [url(secret)] }), rid);
        if (commented) await run("INSERT INTO comments(id,page_id,row_id,author_id,body,rich_body) VALUES(?,?,?,?,?,?)", id(), pageId, rid, owner.id, "", JSON.stringify({ attrs: { attachments: [{ src: url(secret) }] } }));
        else await run("DELETE FROM comments WHERE row_id=?", rid);
      });
  };
  await Promise.all([move().finally(() => (moving = false)), ...asks]);
});

type Scan = "hidden" | "private" | "open" | "all";
type Steps = Partial<Record<Scan, () => Promise<void>>>;
async function scansOf<T>(ask: () => Promise<T>, before: Steps = {}): Promise<{ answer: T; scans: Scan[] }> {
  const db = driver(),
    read = db.all.bind(db);
  const scans: Scan[] = [];
  const spy = mock.method(db, "all", async (...args: Parameters<typeof read>) => {
    if (!args[0].includes("UNION ALL") || !args[0].includes("row_documents")) return await read(...args);
    const scan = args[0].includes("row_trash") ? "hidden" : args[0].includes("LIMIT 1") ? "open" : args[0].includes("r.access='private'") ? "private" : "all";
    const first = !scans.includes(scan);
    scans.push(scan);
    if (first) await before[scan]?.();
    return await read(...args);
  });
  try {
    return { answer: await ask(), scans };
  } finally {
    spy.mock.restore();
  }
}
const setCells = async (rowId: string, fids: string[]) => await run("UPDATE rows SET cells=? WHERE id=?", JSON.stringify({ title: "R", att: fids.map(url) }), rowId);
const grant = async (rowId: string, to: Identity) => await run("INSERT INTO row_grants(row_id,user_id,group_id,role) VALUES(?,?,'','viewer')", rowId, to.id);

test("visible records are looked at only as far as the answer needs", async () => {
  const pageId = await newDatabase("Scans", plain);
  const ask = async (fid: string) => await scansOf(() => hiddenFor(viewer, pageId, fid));
  const lone = await upload(pageId, helper);
  await record(pageId, owner, "private", [["cells", lone]]);
  assert.deepEqual(await ask(lone), { answer: true, scans: ["hidden", "open"] }, "no other record uses it");

  const trashed = await upload(pageId, helper);
  await trash(pageId, await record(pageId, owner, "private", [["cells", trashed]]));
  assert.deepEqual(await ask(trashed), { answer: true, scans: ["hidden", "open"] }, "a record in the trash is no visible use");

  const granted = await upload(pageId, helper);
  await record(pageId, owner, "private", [["cells", granted]]);
  await record(pageId, owner, "private", [["html", granted]], [{ user: viewer }]);
  assert.deepEqual(await ask(granted), { answer: false, scans: ["hidden"] }, "a private record the reader may see uses it");
  assert.equal(await hiddenFor(grouped, pageId, granted), true, "not for somebody without the grant");

  const open = await upload(pageId, helper);
  await record(pageId, owner, "private", [["cells", open]]);
  await record(pageId, editor, "readonly", [["cover", open]]);
  assert.deepEqual(await ask(open), { answer: false, scans: ["hidden", "open"] }, "an open record uses it");

  const short = await upload(pageId, helper),
    long = await upload(pageId, helper, `${short}-more`);
  await record(pageId, owner, "private", [["cells", short]]);
  await record(pageId, editor, "inherit", [["cells", long]]);
  assert.deepEqual(await ask(short), { answer: true, scans: ["hidden", "open", "all"] }, "only a longer id was found");
  await record(pageId, editor, "inherit", [["html", short]]);
  assert.deepEqual(await ask(short), { answer: false, scans: ["hidden", "open", "all"] }, "a use behind the longer id");
  await sameHiddenFiles(readers, pageId);
});

test("somebody who may see every private record does not wait for them to be read", async () => {
  const pageId = await newDatabase("All mine", plain);
  const ask = async (u: Identity, fid: string) => await scansOf(() => hiddenFor(u, pageId, fid));
  const own = await upload(pageId, editor);
  await record(pageId, editor, "private", [["cells", own]], [{ group: team }]);
  await record(pageId, editor, "private", [["html", own]], [{ user: grouped }]);
  assert.deepEqual(await ask(editor, own), { answer: false, scans: [] }, "created all of them");
  assert.deepEqual(await ask(grouped, own), { answer: false, scans: [] }, "holds a grant on all of them");
  assert.deepEqual(await ask(viewer, own), { answer: true, scans: ["hidden"] }, "may see none of them");

  await trash(pageId, await record(pageId, editor, "private", [["cells", own]], [{ user: grouped }]));
  assert.deepEqual(await ask(editor, own), { answer: false, scans: [] }, "one of their own in the trash uses it too");
  assert.deepEqual(await ask(grouped, own), { answer: false, scans: [] }, "one shared with them in the trash uses it too");

  const gone = await upload(pageId, owner);
  const thrown = await record(pageId, owner, "private", [["cells", gone]]);
  assert.equal(await hiddenFor(editor, pageId, gone), true, "a record of somebody else");
  await trash(pageId, thrown);
  assert.equal(await hiddenFor(editor, pageId, gone), true, "the same record in the trash");
  assert.deepEqual(await ask(editor, own), { answer: false, scans: [] });

  const both = await upload(pageId, helper);
  await record(pageId, editor, "private", [["cells", both]], [{ group: team }]);
  await trash(pageId, await record(pageId, owner, "private", [["cells", both]]));
  assert.deepEqual(await ask(editor, both), { answer: false, scans: ["private"] }, "their own record uses it, and a hidden one in the trash");
  const lone = await upload(pageId, helper);
  await trash(pageId, await record(pageId, owner, "private", [["cells", lone]]));
  assert.deepEqual(await ask(editor, lone), { answer: true, scans: ["private", "open"] }, "only a hidden one in the trash uses it");
  await record(pageId, owner, "inherit", [["html", lone]]);
  assert.deepEqual(await ask(editor, lone), { answer: false, scans: ["private", "open"] }, "an open record uses it as well");
  await sameHiddenFiles(readers, pageId);
});

test("a reader who may see every live record has the trash read once", async () => {
  const pageId = await newDatabase("Mixed trash", plain);
  const logo = await upload(pageId, helper);
  await record(pageId, owner, "inherit", [["cells", logo]]);
  for (let i = 0; i < 20; i++) await trash(pageId, await record(pageId, i ? editor : owner, "private", [["cells", logo]]));
  const reads = mock.method(driver(), "all");
  assert.equal(await hiddenFor(editor, pageId, logo), false);
  reads.mock.restore();
  let read = 0;
  for (const call of reads.mock.calls) if (call.arguments[0].includes("FROM row_trash t WHERE")) read += (await call.result)?.length ?? 0;
  assert.equal(read, 20);
  await sameHiddenFiles(readers, pageId);
});

test("a hidden property is no visible use, a use behind it is", async () => {
  const pageId = await newDatabase("Property behind", restricted);
  const own = await upload(pageId, viewer);
  await record(pageId, owner, "inherit", [["secret", own]]);
  assert.equal(await hiddenFor(viewer, pageId, own), true);
  await sameHiddenFiles(readers, pageId);
  await record(pageId, editor, "inherit", [["html", own]]);
  assert.equal(await hiddenFor(viewer, pageId, own), false);
  const open = await upload(pageId, owner);
  await record(pageId, owner, "inherit", [["cells", open]]);
  assert.deepEqual(await scansOf(() => hiddenFor(viewer, pageId, open)), { answer: false, scans: ["hidden"] }, "an open record is read once");
  await sameHiddenFiles(readers, pageId);
});

test("a file moved while it is asked for gets the answer from before or after, never a mix", async () => {
  const pageId = await newDatabase("Between", plain);
  const outside = AsyncLocalStorage.snapshot();
  const file = async (by = helper) => await upload(pageId, by);
  const asked = async (fid: string, at: Scan, change: () => Promise<void>, expected: [before: boolean, after: boolean], why: string) => {
    assert.equal(await hiddenFor(viewer, pageId, fid), expected[0], `${why}: before`);
    let changed: Promise<void> | undefined;
    const step = async () => {
      changed = outside(change);
      if (onPostgres) await changed;
    };
    const { answer, scans } = await scansOf(() => hiddenFor(viewer, pageId, fid), { [at]: step });
    assert.ok(scans.includes(at), `${why}: ${scans.join()}`);
    await changed;
    assert.equal(answer, expected[0], why);
    assert.equal(await hiddenFor(viewer, pageId, fid), expected[1], `${why}: after`);
  };

  const swapped = await file(),
    from = await record(pageId, owner, "private", [["cells", swapped]]),
    to = await record(pageId, owner, "private", []);
  await asked(swapped, "open", async () => { await setCells(to, [swapped]); await setCells(from, []); }, [true, true], "between two hidden records");

  const closing = await file();
  await record(pageId, owner, "private", [["cells", closing]]);
  const shut = await record(pageId, owner, "inherit", [["cells", closing]]);
  await asked(closing, "open", async () => { await run("UPDATE rows SET access='private' WHERE id=?", shut); }, [false, true], "the visible record becomes private");

  const moved = await file();
  await record(pageId, owner, "private", [["cells", moved]]);
  const old = await record(pageId, editor, "inherit", [["cells", moved]]),
    mine = await record(pageId, owner, "private", [], [{ user: viewer }]);
  await asked(moved, "open", async () => { await setCells(mine, [moved]); await setCells(old, []); }, [false, false], "from an open record to one of the reader");

  for (const [why, take] of [
    ["its uploader gets the hidden record", async (hidden: string, _file: string) => await grant(hidden, helper)],
    ["its uploader's own private record takes it", async (_hidden: string, fid: string) => await record(pageId, helper, "private", [["cells", fid]])],
  ] as const) {
    const taken = await file();
    const hidden = await record(pageId, owner, "private", [["cells", taken]]),
      open = await record(pageId, editor, "inherit", []);
    await asked(taken, "open", async () => { await take(hidden, taken); await setCells(open, [taken]); }, [true, true], `${why}, then an open record takes it`);
  }
  await sameHiddenFiles(readers, pageId);
});

test("waiting work of other changes does not touch the look at one file", async () => {
  const pageId = await newDatabase("Hooks", plain);
  const secret = await upload(pageId, owner);
  await record(pageId, owner, "private", [["cells", secret]]);
  const { beforeCommit, drainActivity, afterCommit } = dbContext.hooks;
  const ran: string[] = [];
  dbContext.hooks.beforeCommit = async (actor) => { ran.push("before"); await beforeCommit?.(actor); };
  dbContext.hooks.drainActivity = async () => { ran.push("activity"); await drainActivity?.(); };
  dbContext.hooks.afterCommit = async () => { ran.push("after"); await afterCommit?.(); };
  try {
    const page = await requirePage(viewer, pageId);
    assert.equal(await fileHidden(viewer, page, secret), true);
    assert.deepEqual(ran, []);
    assert.equal(await transaction(async () => await fileHidden(viewer, page, secret)), true, "inside a transaction");
    assert.deepEqual(ran, ["before", "activity", "after"]);
  } finally {
    Object.assign(dbContext.hooks, { beforeCommit, drainActivity, afterCommit });
  }
});

test("the look at one file leaves nothing it read for the rest of the request", async () => {
  const pageId = await newDatabase("Memo", plain);
  const first = await upload(pageId, owner),
    second = await upload(pageId, owner);
  await record(pageId, owner, "private", [["cells", first]]);
  const shared = await record(pageId, owner, "private", [["cells", second]]);
  const outside = AsyncLocalStorage.snapshot();
  await withReadMemo(async () => {
    const page = await requirePage(viewer, pageId);
    let granted: Promise<void> | undefined;
    const step = async () => {
      granted = outside(async () => await transaction(async () => { await grant(shared, viewer); }));
      if (onPostgres) await granted;
    };
    assert.equal((await scansOf(() => fileHidden(viewer, page, first), { hidden: step })).answer, true);
    await granted;
    assert.equal(await fileHidden(viewer, page, second), false, "shared during the look at the first file");
  });
});

test("many files checked in one request read the grants once", async () => {
  const pageId = await newDatabase("Batch", plain);
  const files: string[] = [];
  for (let i = 0; i < 12; i++) {
    files.push(await upload(pageId, owner));
    await record(pageId, owner, "private", [["cells", files[i]]], [{ group: team }]);
  }
  const asked: string[] = [];
  const db = driver();
  const spies = (["all", "values"] as const).map((name) => {
    const read = db[name].bind(db);
    return mock.method(db, name, async (statement: string, ...params: Param[]) => {
      if (statement.includes("row_grants") && !statement.includes("DISTINCT")) asked.push(statement);
      return await read(statement, ...params);
    });
  });
  await withReadMemo(async () => {
    const page = await requirePage(grouped, pageId);
    for (const fid of files) assert.equal(await fileHidden(grouped, page, fid), false);
  });
  for (const spy of spies) spy.mock.restore();
  assert.equal(asked.length, 1, asked.join("\n"));
});

test("a slow look at a file does not bring back rights read before a newer check", async () => {
  for (const wait of [1001, 0]) {
    let now = performance.now();
    const clock = mock.method(performance, "now", () => now);
    await withReadMemo(async () => {
      let finish = () => {};
      const stalled = new Promise<void>((resolve) => (finish = resolve));
      const slow = withMemoAside(async () => {
        await memoized("rights", () => "old");
        await memoized("other", () => "old");
        await stalled;
      });
      now += wait;
      assert.equal(await memoized("rights", () => "new"), "new");
      finish();
      await slow;
      assert.equal(await memoized("rights", () => "read again"), "new");
      assert.equal(await memoized("other", () => "read again"), wait ? "read again" : "old");
    });
    clock.mock.restore();
  }
});

test("a snapshot that fails leaves the answer to the list", async () => {
  const pageId = await newDatabase("Lost", plain);
  const secret = await upload(pageId, owner),
    open = await upload(pageId, owner);
  await record(pageId, owner, "private", [["cells", secret]]);
  await record(pageId, owner, "inherit", [["cells", open]]);
  const warned = mock.method(console, "warn", () => {});
  for (const [fid, hidden] of [[secret, true], [open, false]] as const) {
    const db = driver(),
      read = db.all.bind(db);
    let failed = false;
    const spy = mock.method(db, "all", async (...args: Parameters<typeof read>) => {
      if (failed || !db.inTransaction()) return await read(...args);
      failed = true;
      throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
    });
    assert.equal(await hiddenFor(viewer, pageId, fid), hidden);
    assert.equal(failed, true);
    spy.mock.restore();
  }
  assert.equal(warned.mock.callCount(), 2);
  warned.mock.restore();
});

test("opening one picture reads only the records that use it", async () => {
  const pageId = await newDatabase("Gallery", plain);
  const secret = await upload(pageId, owner),
    picture = await upload(pageId, owner);
  await record(pageId, owner, "private", [["cells", secret]]);
  await record(pageId, owner, "inherit", [["cells", picture]]);
  for (let i = 0; i < 300; i++) await record(pageId, owner, "inherit", [["cells", await upload(pageId, owner)]]);
  const reads = mock.method(driver(), "all");
  assert.equal((await readableFile(viewer, picture)).id, picture);
  await assert.rejects(() => readableFile(viewer, secret), { status: 404 });
  reads.mock.restore();
  let read = 0;
  for (const call of reads.mock.calls) read += (await call.result)?.length ?? 0;
  assert.ok(read < 100, `${read} rows read for two files of 302 records`);
});
