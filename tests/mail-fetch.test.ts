import { z } from "zod";
// Mail checked by the server (#1981, modules/mail/mail-fetch.ts, /api/mail/fetch)
// against a local IMAP server over real TLS (tests/helpers/fake-mail-server.ts):
// who may switch it on, that the sign-in never comes out, when it goes, the
// checks with their pauses, and the attachments saved as files. No network.
import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeMailServer } from "./helpers/fake-mail-server";
import { hasOpenssl } from "./helpers/mail-net";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-mail-fetch-"));
process.env.APP_URL = "https://flowplan.example.test";
const ORIGIN = "https://flowplan.example.test";
const { all, foreignKeyColumns, id, one, run } = await import("../modules/platform/db");
const { saveInstanceSettings } = await import("../modules/instance/instance-settings");
const { resetMailRelayState, setMailRelayTestOptions } = await import("../modules/mail/mail-relay");
const fetcher = await import("../modules/mail/mail-fetch");
const { mailClientBoot } = await import("../modules/mail/mail-client-config");
const { deleteMailVault } = await import("../modules/mail/mail-vault-server");
const { setUserDisabled } = await import("../modules/auth/account-deletion");
const { USER_REFERENCES } = await import("../modules/auth/account-merge");
const { createWorkspace } = await import("../modules/workspaces/seed");
const handler = await import("../app/api/mail/fetch/handler");

const HOST = "mail.example.org";
const skip = hasOpenssl ? false : "needs openssl";
const server = hasOpenssl ? await FakeMailServer.start({ host: HOST, user: "anna@example.org", password: "imap-secret-1" }) : null!;
after(() => server?.close());
const reach = (extra: Parameters<typeof setMailRelayTestOptions>[0] = {}) =>
  setMailRelayTestOptions({ allowLoopback: true, ports: [server.imapPort], ca: server.caPem, lookup: async (host) => (host === HOST ? ["127.0.0.1"] : host === "inside.example.org" ? ["10.0.0.7"] : Promise.reject(new Error("ENOTFOUND"))), ...extra });
if (server) reach();
await saveInstanceSettings({ mailClient: true });

let people = 0;
async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email,locale) VALUES(?,?,?,?,'en')", uid, uid, name, `p${++people}@example.test`);
  const token = randomBytes(16).toString("hex");
  await run("INSERT INTO sessions(token,user_id,groups_json,expires) VALUES(?,?,?,?)", createHash("sha256").update(token).digest("hex"), uid, "[]", Date.now() + 3600_000);
  return { id: uid, workspace: await createWorkspace(uid, name), cookie: `flowplan_session=${token}` };
}
type Person = Awaited<ReturnType<typeof person>>;
const answer = z.looseObject({
  error: z.string().optional(),
  accounts: z.array(z.looseObject({
    accountId: z.string(), state: z.string(), unread: z.number(), checkedAt: z.number().nullable(),
    attachments: z.boolean(), note: z.string().nullable(), folder: z.looseObject({ id: z.string(), title: z.string() }).nullable(),
  })),
});
async function post(who: Person | null, body: Record<string, string | number | boolean>, headers: Record<string, string> = {}) {
  const response = await handler.POST(new Request(`${ORIGIN}/api/mail/fetch`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "accept-language": "en", ...(!!(who) && { cookie: who.cookie }), ...headers }, body: JSON.stringify(body) }));
  const payload = await response.json();
  const result = response.ok ? answer.parse(payload) : answer.partial({ accounts: true }).parse(payload);
  return { status: response.status, body: result };
}
const signIn = { accountId: "acc1", host: HOST, user: "anna@example.org", password: "imap-secret-1" };
const row = async (who: Person) => await one<{ last_uid: number; uid_failures: number; unread: number; next_at: number; state: string; failures: number; note: string | null; folder_id: string | null }>("SELECT * FROM mail_fetch WHERE user_id=?", who.id);
let clock = Date.now();
// The next check, `minutes` later than the last.
const later = (minutes = 6) => fetcher.mailFetchRound((clock += minutes * 60_000));
const files = async (who: Person) => await all<{ name: string; page_id: string; created_by: string; size: number; in_folder: number }>("SELECT name,page_id,created_by,size,in_folder FROM files WHERE created_by=? ORDER BY name", who.id);
const mail = (subject: string, ...attachments: [name: string, content: string | Buffer][]) =>
  [
    `From: Ben <ben@example.net>`,
    `To: anna@example.org`,
    `Subject: ${subject}`,
    `Message-ID: <${randomBytes(6).toString("hex")}@example.net>`,
    `Content-Type: multipart/mixed; boundary="b1"`,
    ``,
    `--b1`,
    `Content-Type: multipart/related; boundary="b2"`,
    ``,
    `--b2`,
    `Content-Type: text/html; charset=utf-8`,
    ``,
    `<p>Hi<img src="cid:logo"></p>`,
    `--b2`,
    `Content-Type: image/png; name="logo.png"`,
    `Content-ID: <logo>`,
    `Content-Disposition: inline; filename="logo.png"`,
    `Content-Transfer-Encoding: base64`,
    ``,
    Buffer.from("logo").toString("base64"),
    `--b2--`,
    ...attachments.flatMap(([name, content]) => [`--b1`, `Content-Type: application/octet-stream; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, `Content-Transfer-Encoding: base64`, ``, (Buffer.isBuffer(content) ? content : Buffer.from(content)).toString("base64").replace(/.{76}/g, "$&\r\n")]),
    `--b1--`,
    ``,
  ].join("\r\n");

test("switched on: only by the person's session, checked first, sealed, never answered", { skip }, async () => {
  const anna = await person("Anna");
  server.deliver("INBOX", mail("one"));
  server.deliver("INBOX", mail("two"));
  assert.equal((await post(null, { action: "on", ...signIn })).status, 401);
  assert.equal((await post(anna, { action: "on", ...signIn }, { origin: "https://evil.example" })).status, 403);
  assert.equal((await post(anna, { action: "on", ...signIn, extra: 1 })).status, 400);
  assert.equal((await post(anna, { action: "on", ...signIn, user: "a\r\nb" })).status, 400);
  // An API token is no session.
  assert.equal((await post(null, { action: "on", ...signIn }, { authorization: "Bearer fp_x" })).status, 401);
  const wrong = await post(anna, { action: "on", ...signIn, password: "nope" });
  assert.deepEqual([wrong.status, wrong.body.error], [400, "The mail server refused the sign-in."]);
  assert.equal(await row(anna), undefined, "nothing kept of a refused sign-in");
  const on = await post(anna, { action: "on", ...signIn });
  assert.equal(on.status, 200, on.body.error);
  assert.deepEqual(on.body.accounts!.map((a) => [a.accountId, a.state, a.unread, a.attachments]), [["acc1", "ok", 2, false]]);
  const stored = JSON.stringify(await row(anna));
  for (const secret of ["imap-secret-1", "anna@example.org", HOST]) {
    assert.ok(!stored.includes(secret), `${secret} is sealed`);
    assert.ok(!JSON.stringify(on.body).includes(secret), `${secret} is not answered`);
  }
  // Nothing was marked as read, and nobody else sees it.
  assert.ok(server.mailboxes.get("INBOX")!.messages.every((m) => !m.flags.includes("\\Seen")));
  const ben = await person("Ben");
  const other = await handler.GET(new Request(`${ORIGIN}/api/mail/fetch`, { headers: { cookie: ben.cookie } }));
  assert.deepEqual(await other.json(), { accounts: [] });
  await post(ben, { action: "off", accountId: "acc1" });
  assert.ok(await row(anna), "another person's switch reaches only their own");
  // The bootstrap carries the count for the locked Mail tab.
  assert.deepEqual((await mailClientBoot({ id: anna.id }))!.fetch!.map((f) => [f.accountId, f.unread]), [["acc1", 2]]);
  await post(anna, { action: "off", accountId: "acc1" });
  assert.equal(await row(anna), undefined);
});

test("only servers the relay would reach, and only with a certificate that is right", { skip }, async () => {
  const anna = await person("Anna");
  for (const host of ["inside.example.org", "127.0.0.1", "10.0.0.7"]) assert.equal((await post(anna, { action: "on", ...signIn, host })).body.error, "The Flowplan server may not connect to this mail server.", host);
  assert.equal((await post(anna, { action: "on", ...signIn, host: "gone.example.org" })).body.error, "The Flowplan server cannot reach the mail server.");
  await saveInstanceSettings({ mailRelayDenyHosts: ["example.org"] });
  assert.equal((await post(anna, { action: "on", ...signIn })).body.error, "The Flowplan server may not connect to this mail server.");
  await saveInstanceSettings({ mailRelayDenyHosts: [] });
  const logins = server.log.filter((l) => l.includes("LOGIN")).length;
  // A certificate for another name, and one of an unknown authority.
  reach({ lookup: async () => ["127.0.0.1"] });
  assert.equal((await post(anna, { action: "on", ...signIn, host: "other.example.org" })).body.error, "The mail server's certificate was refused.");
  reach({ ca: undefined });
  assert.equal((await post(anna, { action: "on", ...signIn })).body.error, "The mail server's certificate was refused.");
  reach();
  assert.equal(server.log.filter((l) => l.includes("LOGIN")).length, logins, "no password went out");
  assert.equal(await row(anna), undefined);
});

test("the checks: every five minutes, less often while it fails, paused by a refused sign-in until a new one", { skip }, async () => {
  const anna = await person("Anna");
  await post(anna, { action: "on", ...signIn });
  clock = Date.now();
  assert.equal(await later(1), 0, "not due yet");
  server.deliver("INBOX", mail("three"));
  assert.equal(await later(), 1);
  const seen = server.mailboxes.get("INBOX")!.messages.length;
  assert.equal((await row(anna))!.unread, seen);
  // Two rounds at once check it once.
  clock += 6 * 60_000;
  assert.deepEqual((await Promise.all([fetcher.mailFetchRound(clock), fetcher.mailFetchRound(clock)])).sort(), [0, 1]);
  // Unreachable: the count stays, the pause grows.
  reach({ lookup: async () => Promise.reject(new Error("ENOTFOUND")) });
  await later();
  const first = await row(anna);
  assert.deepEqual([first!.state, first!.failures, Number(first!.next_at) - clock, first!.unread], ["network", 1, 2 * fetcher.CHECK_EVERY, seen]);
  await later(11);
  assert.equal(Number((await row(anna))!.next_at) - clock, 4 * fetcher.CHECK_EVERY);
  reach();
  await later(21);
  assert.deepEqual([(await row(anna))!.state, (await row(anna))!.failures], ["ok", 0]);
  // The password was changed at the provider.
  server.changePassword("imap-secret-2");
  await later();
  assert.equal((await row(anna))!.state, "auth");
  assert.equal(await later(60 * 24), 0, "paused");
  assert.deepEqual((await mailClientBoot({ id: anna.id }))!.fetch, [], "and no longer counted");
  assert.equal((await post(anna, { action: "renew", ...signIn })).body.accounts![0].state, "auth", "the old one still does not work");
  assert.equal((await post(anna, { action: "renew", ...signIn, password: "imap-secret-2" })).body.accounts![0].state, "ok");
  server.changePassword("imap-secret-1");
  // Renewing never switches on.
  await post(anna, { action: "off", accountId: "acc1" });
  assert.deepEqual((await post(anna, { action: "renew", ...signIn })).body.accounts!, []);
});

test("attachments: from then on, once, into a private folder, without the pictures of the text", { skip }, async () => {
  const anna = await person("Anna");
  server.deliver("INBOX", mail("before", ["old.txt", "old"]));
  assert.equal((await post(anna, { action: "attachments", accountId: "acc1", on: true, workspaceId: anna.workspace })).status, 409, "only once the first switch is on");
  await post(anna, { action: "on", ...signIn });
  const ben = await person("Ben");
  assert.equal((await post(anna, { action: "attachments", accountId: "acc1", on: true, workspaceId: ben.workspace })).status, 403, "not into a workspace of others");
  const on = await post(anna, { action: "attachments", accountId: "acc1", on: true, workspaceId: anna.workspace });
  assert.equal(on.status, 200, on.body.error);
  const folder = on.body.accounts![0].folder!;
  assert.equal(folder.title, "Mail attachments");
  const space = await one<{ visibility: string; owner_id: string }>("SELECT s.visibility,s.owner_id FROM spaces s JOIN pages p ON p.space_id=s.id WHERE p.id=?", folder.id);
  assert.deepEqual([space!.visibility, space!.owner_id], ["private", anna.id]);
  clock = Date.now();
  await later();
  assert.deepEqual(await files(anna), [], "nothing from before");
  const report = Buffer.from("%PDF-1.4 report");
  server.deliver("INBOX", mail("new", ["report.pdf", report], ["notes.txt", "notes"]));
  await later();
  const saved = await files(anna);
  assert.deepEqual(saved.map((f) => [f.name, Number(f.size), f.page_id, Number(f.in_folder)]), [["notes.txt", 5, folder.id, 1], ["report.pdf", report.length, folder.id, 1]]);
  await later();
  assert.equal((await files(anna)).length, 2, "checked again");
  // A check that broke off after saving: the same mail once more.
  await run("UPDATE mail_fetch SET last_uid=last_uid-1 WHERE user_id=?", anna.id);
  await later();
  assert.equal((await files(anna)).length, 2, "no duplicates");
  // The provider numbers the mailbox anew: from here on, not everything again.
  server.mailboxes.get("INBOX")!.uidValidity++;
  await later();
  assert.equal((await files(anna)).length, 2);
  server.deliver("INBOX", mail("after", ["after.txt", "after"]));
  await later();
  assert.equal((await files(anna)).length, 3);
  // Switched off: nothing more, the files stay.
  await post(anna, { action: "attachments", accountId: "acc1", on: false });
  server.deliver("INBOX", mail("off", ["off.txt", "off"]));
  await later();
  assert.equal((await files(anna)).length, 3);
});

async function savingAttachments(t: TestContext, dailyMb?: number) {
  const anna = await person("Anna");
  assert.equal((await post(anna, { action: "on", ...signIn })).status, 200);
  assert.equal((await post(anna, { action: "attachments", accountId: "acc1", on: true, workspaceId: anna.workspace })).status, 200);
  t.after(async () => {
    reach();
    server.failBody = null;
    await post(anna, { action: "off", accountId: "acc1" });
    if (dailyMb !== undefined) await saveInstanceSettings({ mailRelayDailyMb: 2048 });
  });
  if (dailyMb !== undefined) await saveInstanceSettings({ mailRelayDailyMb: dailyMb });
  clock = Date.now();
  return anna;
}

test("attachments: two outages do not use up a new mail's retries", { skip }, async (t) => {
  const anna = await savingAttachments(t);
  reach({ lookup: async () => Promise.reject(new Error("ENOTFOUND")) });
  await later();
  await later(11);
  reach();
  const message = server.deliver("INBOX", mail("contract", ["contract.txt", "contract"]));
  server.failBody = "disconnect";
  await later(21);
  assert.equal((await row(anna))!.failures, 3, "the account still backs off");
  assert.equal(Number((await row(anna))!.last_uid), message.uid - 1);
  server.failBody = null;
  await later(41);
  assert.deepEqual((await files(anna)).map((f) => f.name), ["contract.txt"]);
  assert.equal((await row(anna))!.note, null);
});

test("attachments: a connection lost after each saved part never skips the remaining parts", { skip }, async (t) => {
  const anna = await savingAttachments(t);
  const names = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"];
  const message = server.deliver("INBOX", mail("five parts", ...names.map((name): [string, string] => [name, name])));
  for (const [index, delay] of [6, 11, 21, 41].entries()) {
    let downloads = 0;
    server.failBody = () => ++downloads === 2 ? "disconnect" : null;
    await later(delay);
    const state = (await row(anna))!;
    assert.equal(Number(state.last_uid), message.uid - 1);
    assert.equal(Number(state.uid_failures), 1);
    assert.equal(Number(state.failures), index + 1, "the account still backs off");
    assert.deepEqual((await files(anna)).map((file) => file.name), names.slice(0, index + 1));
  }
  server.failBody = null;
  await later(81);
  assert.equal(Number((await row(anna))!.last_uid), message.uid);
  assert.equal((await row(anna))!.note, null);
  assert.deepEqual((await files(anna)).map((file) => file.name), names);
});

test("attachments: repeated download refusals leave out only the failing mail", { skip }, async (t) => {
  const anna = await savingAttachments(t);
  const broken = server.deliver("INBOX", mail("broken", ["broken.txt", "broken"]));
  server.deliver("INBOX", mail("next", ["next.txt", "next"]));
  server.failBody = "refuse";
  await later();
  await later(11);
  assert.equal(Number((await row(anna))!.last_uid), broken.uid - 1);
  await later(21);
  assert.equal(Number((await row(anna))!.last_uid), broken.uid);
  assert.equal((await row(anna))!.note, "failed");
  await later(41);
  server.failBody = null;
  await later(81);
  assert.deepEqual((await files(anna)).map((f) => f.name), ["next.txt"]);
});

test("attachments: unwrapped base64 one byte over the upload limit leaves room for siblings and later mail", { skip }, async (t) => {
  const anna = await savingAttachments(t);
  await run("UPDATE users SET limits=? WHERE id=?", JSON.stringify({ uploadMb: 1 }), anna.id);
  // Zero bytes encode as A. Remove the line breaks so BODYSTRUCTURE underestimates the decoded size.
  const raw = mail("unwrapped", ["large.bin", Buffer.alloc(1024 * 1024 + 1)], ["small.txt", "small"]);
  server.deliver("INBOX", raw.replace(/^A{76}\r\n/gm, "A".repeat(76)));
  const next = server.deliver("INBOX", mail("next", ["later.txt", "later"]));
  await later();
  const state = (await row(anna))!;
  assert.equal(state.note, "size");
  assert.equal(Number(state.last_uid), next.uid);
  assert.deepEqual((await files(anna)).map((file) => file.name), ["later.txt", "small.txt"]);
});

test("attachments: an oversized transfer leaves room for a sibling and later mail", { skip }, async (t) => {
  const anna = await savingAttachments(t, 1);
  server.deliver("INBOX", mail("large", ["large.bin", randomBytes(800_000)], ["small.txt", "small"]));
  server.deliver("INBOX", mail("later", ["later.txt", "later"]));
  await later();
  assert.deepEqual((await files(anna)).map((f) => f.name), ["later.txt", "small.txt"]);
  assert.equal((await row(anna))!.note, "size");
});

test("attachments: the rest of a multipart mail waits for a fresh daily allowance", { skip }, async (t) => {
  const anna = await savingAttachments(t, 1);
  const message = server.deliver("INBOX", mail("pair", ["a.bin", randomBytes(450_000)], ["b.bin", randomBytes(450_000)]));
  // Two earlier failures on this mail. Saving its first part before the
  // allowance runs out must clear them for the next day's check.
  await run("UPDATE mail_fetch SET pending_uid=?,uid_failures=2 WHERE user_id=?", message.uid, anna.id);
  server.deliver("INBOX", mail("later", ["later.txt", "later"]));
  await later();
  await later();
  await later();
  await later();
  assert.deepEqual((await files(anna)).map((f) => f.name), ["a.bin"]);
  assert.equal(Number((await row(anna))!.last_uid), message.uid - 1);
  assert.equal((await row(anna))!.failures, 0);
  assert.equal(Number((await row(anna))!.uid_failures), 0);
  assert.equal((await row(anna))!.note, null);
  resetMailRelayState();
  await later(24 * 60);
  assert.deepEqual((await files(anna)).map((f) => f.name), ["a.bin", "b.bin", "later.txt"]);
  assert.equal((await row(anna))!.note, null);
});

test("attachments: a removed mail's saved section never skips part of the next mail", { skip }, async (t) => {
  const anna = await savingAttachments(t, 1);
  const original = server.deliver("INBOX", mail("pair", ["first.bin", randomBytes(450_000)], ["second.bin", randomBytes(450_000)]));
  await later();
  const box = server.mailboxes.get("INBOX")!;
  box.messages.splice(box.messages.indexOf(original), 1);
  server.deliver("INBOX", mail("new", ["new.txt", "new"]));
  server.failBody = "refuse";
  await later();
  server.failBody = null;
  await later(11);
  assert.deepEqual((await files(anna)).map((f) => f.name), ["first.bin", "new.txt"]);
});

test("attachments: limits of uploads hold; a full storage waits and goes on; a shared folder gets nothing more", { skip }, async () => {
  const anna = await person("Anna");
  await post(anna, { action: "on", ...signIn });
  const folder = (await post(anna, { action: "attachments", accountId: "acc1", on: true, workspaceId: anna.workspace })).body.accounts![0].folder!;
  clock = Date.now();
  await saveInstanceSettings({ maxUploadMb: 1 });
  server.deliver("INBOX", mail("big", ["big.bin", randomBytes(1_600_000)], ["small.txt", "small"]));
  await later();
  assert.deepEqual((await files(anna)).map((f) => f.name), ["small.txt"]);
  assert.equal((await row(anna))!.note, "size");
  await run("UPDATE users SET limits=? WHERE id=?", JSON.stringify({ storageMb: 1 }), anna.id);
  await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES('filler',?,'filler','text/plain',?,?)", folder.id, 1024 * 1024 - 100, anna.id);
  server.deliver("INBOX", mail("waits", ["waits.txt", "w".repeat(3000)]));
  await later();
  assert.equal((await row(anna))!.note, "storage");
  assert.equal((await row(anna))!.state, "ok", "the count goes on");
  await run("DELETE FROM files WHERE id='filler'");
  await later();
  assert.deepEqual((await files(anna)).map((f) => f.name), ["small.txt", "waits.txt"]);
  assert.equal((await row(anna))!.note, null);
  // Somebody else may see the folder now.
  const ben = await person("Ben");
  await run("INSERT INTO grants(resource_id,user_id,group_id,role) VALUES(?,?,'','viewer')", folder.id, ben.id);
  server.deliver("INBOX", mail("private", ["private.txt", "private"]));
  await later();
  const last = (await files(anna)).find((f) => f.name === "private.txt")!;
  assert.notEqual(last.page_id, folder.id);
  assert.equal((await row(anna))!.folder_id, last.page_id);
});

test("the sign-in goes with the vault, a disabled account and the operator's switch; the switch of the administration pauses", { skip }, async () => {
  const on = async (name: string) => {
    const who = await person(name);
    assert.equal((await post(who, { action: "on", ...signIn })).status, 200);
    return who;
  };
  const anna = await on("Anna");
  await deleteMailVault(anna);
  assert.equal(await row(anna), undefined);
  const ben = await on("Ben");
  await setUserDisabled(ben.id, true);
  assert.equal(await row(ben), undefined);
  const cleo = await on("Cleo");
  // However an account was disabled.
  await run("UPDATE users SET disabled=1 WHERE id=?", cleo.id);
  await fetcher.mailFetchRound(Date.now());
  assert.equal(await row(cleo), undefined);
  assert.equal(USER_REFERENCES["mail_fetch.user_id"], "drop");
  assert.deepEqual(await foreignKeyColumns("mail_fetch", "users"), ["user_id"]);
  const dora = await on("Dora");
  await saveInstanceSettings({ mailClient: false });
  assert.equal(await fetcher.mailFetchRound(Date.now() + 3600_000), 0);
  assert.ok(await row(dora), "paused");
  assert.equal((await post(dora, { action: "off", accountId: "acc1" })).status, 404);
  await saveInstanceSettings({ mailClient: true });
  // A copied row opens nothing: the sign-in is bound to its person.
  const eva = await person("Eva");
  await run("INSERT INTO mail_fetch(user_id,account_id,signin,next_at,created_at) SELECT ?,account_id,signin,0,0 FROM mail_fetch WHERE user_id=?", eva.id, dora.id);
  await fetcher.mailFetchRound(Date.now());
  assert.equal((await row(eva))!.state, "auth");
  process.env.FLOWPLAN_MAIL_FETCH = "off";
  try {
    assert.equal((await mailClientBoot({ id: dora.id }))!.fetch, null);
    const refused = await post(eva, { action: "on", ...signIn });
    assert.deepEqual([refused.status, refused.body.error], [403, "Checking mail on the server is switched off on this instance."]);
    await fetcher.mailFetchRound(Date.now());
    assert.equal(await row(dora), undefined);
  } finally {
    delete process.env.FLOWPLAN_MAIL_FETCH;
  }
});
