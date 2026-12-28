import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { createdResult } from "./helpers/created-result";
import { fakeOfficeServer, newProofPair, proofHeaders } from "./helpers/office-server";
import { tokenResult } from "./helpers/token-result";
import { davRequest, webdavServer } from "./helpers/webdav-server";
import type { Identity } from "../modules/shared/types";

process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-thumb-routes-"));
process.env.APP_URL = "http://app.example.org";
process.env.FLOWPLAN_OCR = "0";
for (const name of ["OFFICE_SERVER_INTERNAL_URL", "OFFICE_WOPI_URL", "OFFICE_ALLOW_PRIVATE"]) delete process.env[name];
const keys = { current: newProofPair(), old: newProofPair() };
const office = await fakeOfficeServer({ keys });
process.env.OFFICE_SERVER_URL = office.url;
after(() => office.close());
const { id, one, run } = await import("../modules/platform/db");
const { handleHttp } = await import("../app/http-entry");
const { cookieName, hash, issueSession, sessionUnlockKey } = await import("../modules/auth/auth");
const { bootstrap, command } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { storeUpload } = await import("../modules/files/page-upload");
const { listFileVersions, replaceFileContent, restoreFileVersion } = await import("../modules/file-versions/file-versions");
const { saveInstanceSettings } = await import("../modules/instance/instance-settings");
const access = await import("../modules/publishing/share-access");
const anyRoute = await import("../app/api/[...path]/handler");
const wopi = await import("../app/api/wopi/files/[id]/[[...path]]/handler");
const webdav = await import("../app/api/webdav/[[...path]]/handler");

const ORIGIN = "http://app.example.org";
const uid = id();
await run("INSERT INTO users(id,subject,name,email,email_verified) VALUES(?,?,?,?,1)", uid, uid, "Ada", "ada@example.org");
const signedIn = await handleHttp(new Request(`${ORIGIN}/`), async () => {
  await issueSession(uid, []);
  return new Response(null);
});
const cookie = signedIn.headers.getSetCookie().find((value) => value.startsWith(`${cookieName}=`))?.split(";")[0] ?? "";
const ada: Identity = { id: uid, name: "Ada", email: "ada@example.org", groups: [], isAdmin: false, disabled: 0, created_at: "", unlockKey: sessionUnlockKey(hash(decodeURIComponent(cookie.slice(cookieName.length + 1)))) };
const wid = await createWorkspace(uid, "Fotos");
const space = (await bootstrap(ada, wid)).spaces[0].id;
const noise = (width: number, height: number) => sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).jpeg().toBuffer();
const [landscape, portrait, square] = await Promise.all([noise(1600, 1200), noise(1200, 1600), noise(1200, 1200)]);
const folder = async (title: string) => createdResult(await command(ada, { action: "page.create", workspaceId: wid, spaceId: space, title, kind: "folder" })).id;
async function photoIn(pageId: string) {
  const file = { id: id(), name: "foto.jpg", mime: "image/jpeg", content: landscape };
  await storeUpload(ada, { id: pageId, workspace_id: wid }, file);
  await run("UPDATE files SET in_folder=1 WHERE id=?", file.id);
  return file.id;
}
const ask = (path: string, headers: Record<string, string> = { cookie }) => handleHttp(new Request(`${ORIGIN}${path}`, { headers }), async () => new Response("page"));
const size = async (answer: Response) => {
  const { width, height } = await sharp(Buffer.from(await answer.arrayBuffer())).metadata();
  return [width, height];
};
const sent = async (answer: Response, bytes: Buffer) => bytes.equals(Buffer.from(await answer.arrayBuffer()));

test("a share link gives small pictures only while it is open and only of its own files", async () => {
  const page = await folder("Geteilt"),
    file = await photoIn(page),
    other = await photoIn(await folder("Privat"));
  const link = async (extra: { password?: string; expiresAt?: number } = {}) => tokenResult(await command(ada, { action: "share.create", pageId: page, role: "viewer", name: "Gast", ...extra })).token;
  const routes = {
    own: (path: string, headers: Record<string, string> = {}) => ask(path, headers),
    "catch-all": async (path: string, headers: Record<string, string> = {}) => await anyRoute.GET(new Request(`${ORIGIN}${path}`, { headers }), { params: Promise.resolve({ path: path.split("?")[0].slice("/api/".length).split("/") }) }),
  };
  for (const [name, get] of Object.entries(routes)) {
    const token = await link(),
      path = `/api/share/${token}/files/${file}?w=640`;
    const small = await get(path);
    assert.equal(small.status, 200, name);
    const tag = small.headers.get("etag") ?? "";
    assert.deepEqual(await size(small), [640, 480], name);
    assert.equal((await get(path, { "If-None-Match": tag })).status, 304, name);
    assert.ok(await sent(await get(`/api/share/${token}/files/${file}`), landscape), name);
    const refused = async (address: string, status: number, note: string) => {
      for (const known of ["", tag, "*"]) {
        const answer = await get(address, known ? { "If-None-Match": known } : {});
        assert.equal(answer.status, status, `${name}: ${note}`);
        assert.ok(!answer.headers.get("content-type")?.startsWith("image/"), `${name}: ${note}`);
      }
    };
    assert.equal((await ask(`/api/files/${other}?w=640`)).status, 200);
    await refused(`/api/share/${token}/files/${other}?w=640`, 404, "another folder's file");

    const locked = await link({ password: "geheim-123" }),
      lockedPath = `/api/share/${locked}/files/${file}?w=640`;
    await refused(lockedPath, 401, "password missing");
    const { value } = await access.unlockShare(locked, "geheim-123", "10.0.0.1");
    assert.deepEqual(await size(await get(lockedPath, { cookie: `${access.SHARE_COOKIE}=${encodeURIComponent(value)}` })), [640, 480], name);

    await run("UPDATE share_links SET expires_at=? WHERE token=?", Date.now() - 1000, locked);
    await refused(lockedPath, 410, "expired");
    await command(ada, { action: "share.revoke", pageId: page, token });
    await refused(path, 404, "revoked");
  }
});

test("a new version, a restored one and a save over WebDAV change the small picture", async (t) => {
  const file = await photoIn(await folder("Versionen"));
  const path = `/api/files/${file}?w=640`;
  const seen = new Set<string>();
  const shows = async (expected: number[], note: string) => {
    const answer = await ask(path, { cookie, "If-None-Match": [...seen].join(", ") });
    assert.equal(answer.status, 200, note);
    seen.add(answer.headers.get("etag") ?? "");
    assert.deepEqual(await size(answer), expected, note);
    const key = (await one<{ content_key: string | null }>("SELECT content_key FROM files WHERE id=?", file))?.content_key ?? file;
    assert.ok([...(globalThis.flowplanFileThumbs?.cache.keys() ?? [])].some((kept) => kept.startsWith(`${key}\n`)), note);
  };
  await shows([640, 480], "uploaded");

  const incoming = join(mkdtempSync(join(tmpdir(), "flowplan-thumb-incoming-")), "foto.jpg");
  writeFileSync(incoming, portrait);
  await replaceFileContent(ada, file, { path: incoming, name: "foto.jpg", mime: "image/jpeg", size: portrait.length });
  await shows([640, 853], "replaced");
  const old = (await listFileVersions(ada, file)).versions.findLast(({ id: version }) => version)?.id ?? "";
  assert.ok(await sent(await ask(`/api/files/${file}?w=640&fileVersion=${old}`), landscape), "an earlier version is sent as stored");

  await restoreFileVersion(ada, file, old);
  await shows([640, 480], "restored");

  await saveInstanceSettings({ webdav: true });
  const server = await webdavServer(webdav);
  t.after(() => server.close());
  const { password } = z.object({ password: z.string() }).parse(await command(ada, { action: "webdav.create", name: "Test", scope: "write", spaces: null }));
  const headers = { authorization: `Basic ${Buffer.from(`x:${password}`).toString("base64")}` };
  const listed = await davRequest(server.port, "PROPFIND", "/api/webdav/", { headers: { ...headers, depth: "1" } });
  const hrefs = (xml: string) => [...xml.matchAll(/<d:response><d:href>([^<]*)<\/d:href>/g)].map((match) => match[1]);
  const root = hrefs(listed.text).at(-1) ?? "";
  const inWorkspace = await davRequest(server.port, "PROPFIND", root, { headers: { ...headers, depth: "1" } });
  const spaceHref = hrefs(inWorkspace.text).find((href) => href.includes("Versionen")) ?? "";
  const address = `${spaceHref.replace(/\/$/, "")}/foto.jpg`;
  const read = await davRequest(server.port, "GET", `${address}?w=640`, { headers });
  assert.equal(read.status, 200, address);
  assert.ok(read.body.equals(landscape), "WebDAV sends the file as stored");
  assert.ok((await davRequest(server.port, "PUT", address, { headers, body: square })).status < 300);
  await shows([640, 640], "saved over WebDAV");
});

test("crops, downloads and the office editor get the file as before", async () => {
  const page = await folder("Andere Wege"),
    file = await photoIn(page);
  const crop = "crop=0.5,0.5,0.5,0.5";
  const [cropped, plainCrop] = [await ask(`/api/files/${file}?w=640&${crop}`), await ask(`/api/files/${file}?${crop}`)];
  assert.equal(cropped.headers.get("etag"), plainCrop.headers.get("etag"));
  assert.deepEqual(await size(cropped), await size(plainCrop));
  assert.ok(await sent(await ask(`/api/files/${file}?w=640&download=1`), landscape));
  for (const query of ["w=360", "w=641", "w=99999", "w=x", "w=%36%34%30", "w=640&w=640", "v=1&w=640&v=2"]) assert.ok(await sent(await ask(`/api/files/${file}?${query}`), landscape), query);
  assert.deepEqual(await size(await ask(`/api/files/${file}?w=640&v=2`)), [640, 480]);

  await run("UPDATE files SET name='Plan.docx',mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document' WHERE id=?", file);
  const opened = await handleHttp(
    new Request(`${ORIGIN}/api/office/open`, { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ fileId: file }) }),
    async () => new Response("page"),
  );
  const session = await opened.text();
  assert.equal(opened.status, 200, session);
  const { token } = z.object({ token: z.string() }).parse(JSON.parse(session));
  await run("UPDATE files SET mime='image/jpeg' WHERE id=?", file);
  const url = `${ORIGIN}/api/wopi/files/${file}/contents?access_token=${token}&w=640`;
  const contents = await wopi.GET(new Request(url, { headers: proofHeaders(url, token, keys) }), { params: Promise.resolve({ id: file, path: ["contents"] }) });
  assert.equal(contents.status, 200);
  assert.ok(await sent(contents, landscape));
});

test("a small picture of a protected page is marked to stay out of the offline copy", async () => {
  const page = await folder("Geschützt"),
    file = await photoIn(page);
  assert.equal((await ask(`/api/files/${file}?w=640`)).headers.get("x-flowplan-no-copy"), null);
  await command(ada, { action: "protection.set", spaceId: space, password: "geheim-123" });
  await command(ada, { action: "protection.page", pageId: page, protected: true });
  const open = await ask(`/api/files/${file}?w=640`);
  assert.equal(open.status, 200);
  assert.equal(open.headers.get("x-flowplan-no-copy"), "1");
  const tag = open.headers.get("etag") ?? "";
  assert.equal((await ask(`/api/files/${file}?w=640`, { cookie, "If-None-Match": tag })).headers.get("x-flowplan-no-copy"), "1");
  await command(ada, { action: "protection.lock", spaceId: null });
  for (const known of ["", tag]) assert.equal((await ask(`/api/files/${file}?w=640`, { cookie, "If-None-Match": known })).status, 423);
});
