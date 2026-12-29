import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
import { startFakeLdap, type FakeEntry } from "./helpers/fake-ldap";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-contact-photo-"));
const BASE = "dc=example,dc=org",
  SERVICE = `cn=flowplan,${BASE}`,
  ALICE = `uid=alice,${BASE}`;
const alice: FakeEntry = {
  attrs: {
    objectClass: ["top", "person", "inetOrgPerson"],
    cn: ["Alice Adler"],
    givenName: ["Alice"],
    sn: ["Adler"],
    entryUUID: ["00000001-aaaa-bbbb-cccc-000000000000"],
    telephoneNumber: ["+49 30 1"],
    jpegPhoto: [Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9])],
  },
};
const fake = await startFakeLdap(
  new Map<string, FakeEntry>([
    [BASE, { attrs: { objectClass: ["domain"], dc: ["example"] } }],
    [SERVICE, { password: "service-pw", attrs: { objectClass: ["person"], cn: ["flowplan"] } }],
    [ALICE, alice],
  ]),
);
after(() => fake.close());
Object.assign(process.env, { LDAP_URL: fake.url, LDAP_BIND_DN: SERVICE, LDAP_BIND_PASSWORD: "service-pw", LDAP_CONTACTS_BASE_DN: BASE, LDAP_TIMEOUT_MS: "5000" });

const { id, run, one } = await import("../modules/platform/db");
const { bootstrap, command } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { tick } = await import("../modules/workspaces/workspace-live");
const { watchWorkspace } = await import("../modules/app-shell/watch-workspace");
const { importContacts, syncContactsNow } = await import("../modules/contacts/contacts-ldap");
const { mergeContacts } = await import("../modules/contacts/contact-duplicates");

async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.org`);
  return { id: uid, name, email: `${name}@example.org`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await person("owner"),
  member = await person("member"),
  wid = await createWorkspace(owner.id, "Team"),
  { spaces } = await bootstrap(owner, wid);
await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, member.id, "editor");
await run("INSERT INTO ldap_accounts(user_id,dn,username,created_at) VALUES(?,?,?,?)", owner.id, `uid=owner,${BASE}`, "owner", Date.now());
const contacts = async (title: string) =>
  createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId: spaces[0].id, kind: "database", databaseKind: "contacts", title })).id;

const heard = new Set<string>();
const stop = watchWorkspace(member, wid, (event) => {
  const signal: { type: string; parts?: string[] } = JSON.parse(event.replace(/^data: /, "").trim());
  if (signal.type === "changed") for (const part of signal.parts ?? []) heard.add(part);
});
after(stop);
async function settled() {
  for (let i = 0; i < 20; i++) {
    while (!(await tick())) await setImmediate();
    await setImmediate();
  }
}
async function favouriteAsksAgain<Result>(pageId: string, rowId: string, work: () => Promise<Result>) {
  await command(member, { action: "favorite.row", pageId, rowId, value: true });
  await settled();
  heard.clear();
  await work();
  await settled();
  assert.ok(heard.has("profile") || heard.has("tree"), `only ${[...heard].join()}`);
  return (await bootstrap(member, wid)).favoriteRows.find((row) => row.rowId === rowId)?.icon ?? "";
}

test("a photo that leaves the directory leaves the favourites of an open window", async () => {
  const pageId = await contacts("Verzeichnis");
  assert.equal((await importContacts(owner, pageId, { entries: [ALICE] })).created, 1);
  const rowId = (await one<{ row_id: string }>("SELECT row_id FROM contact_ldap_links"))!.row_id;
  const icon = await favouriteAsksAgain(pageId, rowId, async () => {
    assert.match((await one<{ icon: string }>("SELECT icon FROM rows WHERE id=?", rowId))!.icon, /^\/api\/files\//);
    alice.attrs.jpegPhoto = [];
    alice.attrs.telephoneNumber = ["+49 30 2"];
    assert.equal((await syncContactsNow(owner, pageId)).updated, 1);
  });
  assert.equal(icon, "");
});

test("a photo taken over from a merged contact reaches the favourites of an open window", async () => {
  const pageId = await contacts("Kunden");
  const create = async (phone: string) => createdResult(await command(owner, { action: "row.create", pageId, cells: { firstName: "Anna", lastName: "Schmidt", phone } })).id;
  const [keep, other] = [await create("1"), await create("2")];
  await run("UPDATE rows SET icon='star' WHERE id=?", other);
  assert.equal(await favouriteAsksAgain(pageId, keep, () => mergeContacts(owner, pageId, { keep, merge: [other] })), "star");
});
