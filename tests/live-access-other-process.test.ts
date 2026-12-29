import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../modules/shared/types";
import { onPostgres } from "./helpers/backend";
import { createdResult } from "./helpers/created-result";
import { inRequestScope } from "./helpers/next-request";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-live-access-"));
process.env.BETTER_AUTH_SECRET ||= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const { id, one, run } = await import("../modules/platform/db");
const { command, bootstrap } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { newOfficeFile } = await import("../modules/folders/office-new");
const { state, tick } = await import("../modules/workspaces/workspace-live");
const { requirePage } = await import("../modules/workspaces/permissions");
const { withReadMemo } = await import("../modules/platform/read-memo");
const { createSession, cookieName } = await import("../modules/auth/auth");

async function person(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email,email_verified) VALUES(?,?,?,?,1)", uid, uid, name, `${uid}@example.test`);
  return { id: uid, name, email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const owner = await person("Olga");
const wid = await createWorkspace(owner.id, "Live");
const spaceId = (await bootstrap(owner, wid)).spaces[0].id;
const create = async (kind: string) => createdResult(await command(owner, { action: "page.create", workspaceId: wid, spaceId, title: kind, kind })).id;

async function removedElsewhere(t: TestContext, pageId: string, open: (request: (path: string) => Request, member: Identity) => Promise<Response>) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const member = await person("Dan");
  await run("INSERT INTO members VALUES(?,?,?)", wid, member.id, "editor");
  const { token } = await createSession(member.id, [], undefined, {}, new Headers());
  const leave = new AbortController();
  const request = (path: string) => new Request(`http://localhost:3000${path}`, { headers: { Accept: "text/event-stream", Cookie: `${cookieName}=${token}` }, signal: leave.signal });
  return await withReadMemo(async () => {
    const response = await open(request, member);
    assert.equal(response.status, 200);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    await tick();
    await run("UPDATE pages SET title=title WHERE id=?", pageId);
    await requirePage(member, pageId);
    const database = await one<{ file: string }>("SELECT file FROM pragma_database_list WHERE name='main'");
    const other = new DatabaseSync(String(database?.file));
    other.prepare("DELETE FROM members WHERE workspace_id=? AND user_id=?").run(wid, member.id);
    other.close();
    await requirePage(member, pageId);
    state.remote.trees.add("*");
    await tick();
    const chunks: string[] = [];
    const late = setTimeout(() => leave.abort(), 2000);
    for (let next = await reader.read(); !next.done; next = await reader.read()) chunks.push(next.value);
    clearTimeout(late);
    return { last: chunks.at(-1), late: leave.signal.aborted };
  });
}

test("a document's stream ends for a member another process removed", { skip: onPostgres }, async (t) => {
  const { GET } = await import("../app/api/[...path]/handler");
  const pageId = await create("document");
  const { generation } = (await one<{ generation: string }>("SELECT generation FROM documents WHERE page_id=?", pageId))!;
  const seen = await removedElsewhere(t, pageId, async (request) => {
    const req = request(`/api/documents/live?page=${pageId}&generation=${generation}&client=${id()}`);
    return (await inRequestScope(req, async () => await GET(req, { params: Promise.resolve({ path: ["documents", "live"] }) }))).value;
  });
  assert.deepEqual(seen, { last: 'data: {"type":"revoked"}\n\n', late: false });
});

test("an office file's stream ends for a member another process removed", { skip: onPostgres }, async (t) => {
  const { GET } = await import("../app/api/office/files/[id]/[action]/handler");
  const folder = await create("folder");
  const file = (await newOfficeFile(owner, { pageId: folder, kind: "sheet", name: "Plan" })).id;
  const seen = await removedElsewhere(t, folder, async (request) => {
    const req = request(`/api/office/files/${file}/live?client=${id()}`);
    return (await inRequestScope(req, async () => await GET(req, { params: Promise.resolve({ id: file, action: "live" }) }))).value;
  });
  assert.deepEqual(seen, { last: 'data: {"type":"revoked"}\n\n', late: false });
});
