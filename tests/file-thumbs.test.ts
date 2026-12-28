import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { z } from "zod";

const dir = mkdtempSync(join(tmpdir(), "flowplan-file-thumbs-"));
process.env.FLOWPLAN_DATA_DIR = dir;
process.env.APP_URL = "https://app.example.org";
const { id, run } = await import("../modules/platform/db");
const { handleHttp } = await import("../app/http-entry");
const { cookieName, issueSession } = await import("../modules/auth/auth");
const { bootstrap, command } = await import("../modules/api/api");

async function person(name: string) {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, `sub-${uid}`, name, `${name.toLowerCase()}@example.org`);
  const signedIn = await handleHttp(new Request("https://app.example.org/"), async () => {
    await issueSession(uid, []);
    return new Response(null);
  });
  const cookie = signedIn.headers.getSetCookie().find((value) => value.startsWith(`${cookieName}=`))?.split(";")[0] ?? "";
  return { uid, cookie, user: { id: uid, name, email: `${name.toLowerCase()}@example.org`, groups: [], isAdmin: false, disabled: 0, created_at: "" } };
}

test("a small picture from the cache still needs the right to read the file", async () => {
  const ada = await person("Ada");
  const eve = await person("Eve");
  const wid = id();
  await run("INSERT INTO workspaces(id,name) VALUES(?,?)", wid, "Team");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, ada.uid, "owner");
  await run("INSERT INTO spaces(id,workspace_id,name) VALUES(?,?,?)", id(), wid, "Bereich");
  const boot = await bootstrap(ada.user);
  const page = z.object({ id: z.string() }).parse(await command(ada.user, { action: "page.create", workspaceId: wid, spaceId: boot.spaces[0].id, title: "Fotos" }));
  const fid = id();
  const photo = await sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  mkdirSync(join(dir, "uploads"), { recursive: true });
  const stored = join(dir, "uploads", fid);
  writeFileSync(stored, photo);
  await run("INSERT INTO files(id,page_id,name,mime,size,created_by) VALUES(?,?,?,?,?,?)", fid, page.id, "foto.jpg", "image/jpeg", photo.length, ada.uid);
  const ask = (cookie: string, headers: Record<string, string> = {}) => handleHttp(new Request(`https://app.example.org/api/files/${fid}?w=640`, { headers: { cookie, ...headers } }), async () => new Response("page"));

  const drawn = await ask(ada.cookie);
  assert.equal(drawn.status, 200);
  const small = Buffer.from(await drawn.arrayBuffer());
  const { width, height } = await sharp(small).metadata();
  assert.deepEqual([width, height], [640, 853]);
  const tag = drawn.headers.get("etag") ?? "";

  rmSync(stored);
  const cached = await ask(ada.cookie);
  assert.equal(cached.status, 200);
  assert.ok(small.equals(Buffer.from(await cached.arrayBuffer())));
  assert.equal((await ask(ada.cookie, { "If-None-Match": tag })).status, 304);

  assert.equal((await ask(eve.cookie)).status, 403);
  assert.equal((await ask(eve.cookie, { "If-None-Match": tag })).status, 403);
  assert.equal((await ask("")).status, 401);

  await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, ada.uid);
  assert.equal((await ask(ada.cookie)).status, 403);
  assert.equal((await ask(ada.cookie, { "If-None-Match": tag })).status, 403);
});
