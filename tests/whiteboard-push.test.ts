import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import * as Y from "yjs";
import type { Identity } from "../modules/shared/types";
import { onPostgres } from "./helpers/backend";
import { createdResult } from "./helpers/created-result";
import { beforeStatements } from "./helpers/statement-hook";
import { inRequestScope } from "./helpers/next-request";
import { tokenResult } from "./helpers/token-result";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-wbpush-"));
const bus: { fp: string; t?: string; p?: unknown }[] = [];
const { send: processSend, connected } = process;
process.connected = true;
process.send = (message: { fp: string }) => {
  if (message.fp === "bus") bus.push(JSON.parse(JSON.stringify(message)));
  return true;
};
process.env.FLOWPLAN_PROCESS_INDEX = "1";
process.env.FLOWPLAN_PROCESSES_TOTAL = "2";
process.env.FLOWPLAN_PROCESS_ROLE = "primary";
after(() => {
  process.send = processSend;
  process.connected = connected;
});
const { id, one, run, transaction } = await import("../modules/platform/db");
const { dbContext } = await import("../modules/platform/db-driver/context");
const { command, bootstrap, pageData } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { syncWhiteboard, restoreWhiteboardSnapshot } = await import("../modules/whiteboards/whiteboard");
const { facilitate } = await import("../modules/whiteboards/whiteboard-facilitation");
const { signalBoard, watchBoard } = await import("../modules/whiteboards/whiteboard-presence");
const { applyPushedChange, PUSH_LIMIT, RECHECK_MS } = await import("../modules/whiteboards/whiteboard-push");
const { installPrivateRouting, newClientId, privateUpdate, setPrivateRouting, withoutClients } = await import("../modules/whiteboards/whiteboard-private-mode");
const { tick } = await import("../modules/workspaces/workspace-live");
const { requirePage } = await import("../modules/workspaces/permissions");
const { withReadMemo } = await import("../modules/platform/read-memo");
const { syncSharedBoard, watchSharedBoard } = await import("../modules/publishing/share-canvas");

async function user(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${uid}@example.test`);
  return { id: uid, name, email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const mara = await user("Mara"),
  ben = await user("Ben"),
  wid = await createWorkspace(mara.id, "Boards"),
  space = (await bootstrap(mara, wid)).spaces[0].id;
await run("INSERT INTO members VALUES(?,?,?)", wid, ben.id, "editor");
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const create = async () => createdResult(await command(mara, { action: "page.create", workspaceId: wid, spaceId: space, title: "Board", kind: "whiteboard" })).id;

type Signal = { type: string; from?: string; update?: string; generation?: string };
function parse(chunk: string): Signal | null {
  const match = /^data: (.*)\n\n$/s.exec(chunk);
  return match ? JSON.parse(match[1]) : null;
}
function listen(pageId: string, content = true) {
  const chunks: string[] = [];
  const stop = watchBoard(pageId, "listener", (chunk) => chunks.push(chunk), () => content);
  return { chunks, stop, changed: () => chunks.map(parse).filter((event): event is Signal => event?.type === "changed") };
}
async function browser(pageId: string, who = mara) {
  const { whiteboard } = await pageData(who, pageId);
  assert.ok(whiteboard);
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(whiteboard.state, "base64"));
  const items = doc.getMap<Y.Map<unknown>>("items");
  installPrivateRouting(doc, items);
  const tag = crypto.randomUUID();
  const input = () => ({ pageId, generation: whiteboard.generation, update: b64(Y.encodeStateAsUpdate(doc)), client: tag });
  return {
    doc,
    items,
    tag,
    generation: whiteboard.generation,
    input,
    add(text: string) {
      const key = crypto.randomUUID();
      items.set(key, new Y.Map<unknown>(Object.entries({ type: "sticky", text, x: 0, y: 0, w: 100, h: 100, z: 1 })));
      return key;
    },
    async sync(vector = Y.encodeStateVector(doc)) {
      const result = await command(who, { action: "whiteboard.sync", ...input(), vector: b64(vector) });
      Y.applyUpdate(doc, Buffer.from(z.object({ state: z.string() }).parse(result).state, "base64"), "remote");
    },
  };
}

test("the signal carries the change: another open board shows it without asking", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  for (let i = 0; i < 200; i++) a.add(`Note ${i}`);
  const extra = a.add("Goes away");
  await a.sync();
  const b = await browser(pageId, ben);
  const { changed, stop } = listen(pageId);
  try {
    const [first] = a.items.keys();
    a.items.get(first)!.set("x", 420);
    await a.sync();
    a.items.delete(extra);
    await a.sync();
    a.add("New one");
    await a.sync();
    const signals = changed();
    assert.equal(signals.length, 3);
    for (const signal of signals) {
      assert.equal(signal.from, a.tag);
      assert.equal(signal.generation, a.generation);
      assert.ok(signal.update && signal.update.length < 600, `${signal.update?.length} characters`);
      assert.equal(applyPushedChange(b.doc, b.generation, signal), true);
    }
    assert.deepEqual(b.items.toJSON(), a.items.toJSON());
    assert.deepEqual(Y.encodeStateVector(b.doc), Y.encodeStateVector(a.doc));
  } finally {
    stop();
  }
});

test("a missed change before it, another generation, damaged or missing bytes: the board has to sync", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  const key = a.add("Start");
  await a.sync();
  const b = await browser(pageId, ben);
  const { changed, stop } = listen(pageId);
  try {
    a.items.get(key)!.set("x", 1);
    await a.sync();
    a.items.get(key)!.set("x", 2);
    await a.sync();
    const [, second] = changed();
    const untouched = Y.encodeStateAsUpdate(b.doc);
    assert.equal(applyPushedChange(b.doc, "another generation", second), false);
    assert.equal(applyPushedChange(b.doc, b.generation, { generation: b.generation }), false);
    assert.equal(applyPushedChange(b.doc, b.generation, { generation: b.generation, update: "%%%" }), false);
    assert.deepEqual(Y.encodeStateAsUpdate(b.doc), untouched);
    assert.equal(applyPushedChange(b.doc, b.generation, second), false);
    await b.sync();
    assert.deepEqual(b.items.toJSON(), a.items.toJSON());
    assert.equal(b.doc.store.pendingStructs, null);
  } finally {
    stop();
  }
});

test("a deleted private note, whose deletion nobody else can apply, does not make every change a request", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  const key = a.add("Start");
  const hidden = new Y.Doc();
  hidden.getMap("items").set("private", new Y.Map([["text", "Gone"]]));
  hidden.getMap("items").delete("private");
  Y.applyUpdate(a.doc, withoutClients(Y.encodeStateAsUpdate(hidden), [hidden.clientID]));
  await a.sync();
  const b = await browser(pageId, ben);
  assert.ok(b.doc.store.pendingDs, "the open deletion came with the board");
  const { changed, stop } = listen(pageId);
  try {
    for (let x = 1; x <= 4; x++) {
      a.items.get(key)!.set("x", x);
      await a.sync();
    }
    const [first, second, , fourth] = changed();
    assert.equal(applyPushedChange(b.doc, b.generation, first), true);
    assert.equal(applyPushedChange(b.doc, b.generation, second), true);
    assert.equal(b.items.get(key)?.get("x"), 2);
    assert.equal(applyPushedChange(b.doc, b.generation, fourth), false);
  } finally {
    stop();
  }
});

test("a save that is rolled back sends no content", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const { chunks, changed, stop } = listen(pageId);
  const before = bus.length;
  const failed = new Error("later step failed");
  try {
    a.add("Never saved");
    await assert.rejects(
      transaction(async () => {
        await syncWhiteboard(mara, a.input());
        throw failed;
      }),
      failed,
    );
    await transaction(async () => {
      await assert.rejects(
        transaction(async () => {
          await syncWhiteboard(mara, a.input());
          throw failed;
        }),
        failed,
      );
    });
    const { beforeCommit } = dbContext.hooks;
    dbContext.hooks.beforeCommit = async () => {
      throw failed;
    };
    try {
      await assert.rejects(transaction(async () => await syncWhiteboard(mara, a.input())), failed);
    } finally {
      dbContext.hooks.beforeCommit = beforeCommit;
    }
    const stored = await browser(pageId, ben);
    assert.equal(stored.items.size, 0);
    for (const signal of changed()) assert.equal(signal.update, undefined);
    assert.doesNotMatch(chunks.join(""), /"update"/);
    assert.doesNotMatch(JSON.stringify(bus.slice(before)), /"update"/);
    await a.sync();
    assert.ok(changed().at(-1)?.update);
  } finally {
    stop();
  }
});

test("PostgreSQL: a commit that saved nothing, after a swallowed failure, sends no content and fails", { skip: !onPostgres && "needs PostgreSQL" }, async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const { chunks, stop } = listen(pageId);
  const before = bus.length;
  const { drainActivity } = dbContext.hooks;
  dbContext.hooks.drainActivity = async () => {
    await assert.rejects(run("SELECT 1/0"));
  };
  try {
    a.add("Never saved");
    await assert.rejects(transaction(async () => await syncWhiteboard(mara, a.input())), /rolled the transaction back/);
  } finally {
    dbContext.hooks.drainActivity = drainActivity;
    stop();
  }
  assert.equal((await browser(pageId, ben)).items.size, 0);
  assert.doesNotMatch(chunks.join(""), /"update"/);
  assert.doesNotMatch(JSON.stringify(bus.slice(before)), /"update"/);
});

test("a large change and a restored version send the bare signal", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const { changed, stop } = listen(pageId);
  try {
    a.add("x".repeat(PUSH_LIMIT));
    await a.sync();
    const large = changed().at(-1);
    assert.deepEqual(large, { type: "changed", from: a.tag });
    const page = await one<Parameters<typeof restoreWhiteboardSnapshot>[0]>("SELECT * FROM pages WHERE id=?", pageId);
    assert.ok(page);
    await transaction(async () => await restoreWhiteboardSnapshot(page, Y.encodeStateAsUpdate(new Y.Doc()), mara.id));
    assert.deepEqual(changed().at(-1), { type: "changed" });
  } finally {
    stop();
  }
});

test("private notes are in no signal, neither while they are written nor at the reveal", async () => {
  const pageId = await create();
  const SECRET = "Layoffs in sales";
  const hidden = (chunks: string[]) => {
    for (const event of chunks.map(parse)) {
      assert.doesNotMatch(JSON.stringify(event), /Layoffs/);
      if (event?.update) assert.doesNotMatch(Buffer.from(event.update, "base64").toString("latin1"), /Layoffs/);
    }
  };
  const a = await browser(pageId),
    b = await browser(pageId, ben);
  a.add("Agenda");
  await a.sync();
  const { id: session } = z.object({ id: z.string() }).parse(await facilitate(mara, pageId, { action: "private.start" }));
  const { chunks, changed, stop } = listen(pageId);
  try {
    const client = newClientId(b.doc);
    b.add("Shared before joining");
    setPrivateRouting(b.doc, { client });
    b.add(SECRET);
    await facilitate(ben, pageId, { action: "private.sync", session, client, update: b64(privateUpdate(b.doc, [client], new Map())) });
    await b.sync();
    const signal = changed().at(-1);
    assert.ok(signal?.update, "the shared note is pushed");
    hidden(chunks);
    await facilitate(mara, pageId, { action: "private.reveal", session });
    assert.deepEqual(changed().at(-1), { type: "changed" });
    hidden(chunks);
  } finally {
    stop();
  }
});

test("guests get the bare signal; their own changes reach the members without content", async () => {
  const pageId = await create();
  const { token } = tokenResult(await command(mara, { action: "share.create", pageId, role: "editor", name: "Workshop" }));
  const guest = await syncSharedBoard(token, { pageId });
  const seen: string[] = [];
  const leave = watchSharedBoard(token, pageId, crypto.randomUUID(), (chunk) => seen.push(chunk));
  const { changed, stop } = listen(pageId);
  try {
    const a = await browser(pageId);
    a.add("Internal");
    await a.sync();
    assert.ok(changed().at(-1)?.update);
    assert.deepEqual(seen.map(parse).filter((event) => event?.type === "changed"), [{ type: "changed", from: a.tag }]);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Buffer.from(guest.state, "base64"));
    doc.getMap("items").set("g1", new Y.Map<unknown>(Object.entries({ type: "sticky", text: "From a guest", x: 0, y: 0, w: 100, h: 100, z: 1 })));
    await syncSharedBoard(token, { pageId, generation: guest.generation, update: b64(Y.encodeStateAsUpdate(doc)), client: "guest-tab" });
    assert.deepEqual(changed().at(-1), { type: "changed", from: "guest-tab" });
  } finally {
    stop();
    leave();
  }
});

async function session(who: Identity) {
  const { createSession, cookieName, sessionUnlockKey } = await import("../modules/auth/auth");
  const { hash } = await import("../modules/platform/hash");
  const { token } = await createSession(who.id, [], undefined, {}, new Headers());
  return { headers: { Cookie: `${cookieName}=${token}` }, unlocking: { ...who, unlockKey: sessionUnlockKey(hash(token)) } };
}
async function streams(pageId: string, who: Identity, headers?: Record<string, string>) {
  const { GET } = await import("../app/api/[...path]/handler");
  headers ??= (await session(who)).headers;
  return async (query: string) => {
    await tick();
    const leave = new AbortController();
    const path = `/api/whiteboards/${pageId}/cursors`;
    const request = new Request(`http://localhost:3000${path}${query}`, { headers: { Accept: "text/event-stream", ...headers }, signal: leave.signal });
    const { value } = await inRequestScope(request, async () => await GET(request, { params: Promise.resolve({ path: path.split("/").slice(2) }) }));
    assert.equal(value.status, 200);
    assert.ok(value.body);
    const reader = value.body.pipeThrough(new TextDecoderStream()).getReader();
    const early: string[] = [];
    const named = query.startsWith(`?account=${who.id}`) && !headers.Authorization;
    if (named) for (let chunk = (await reader.read()).value; chunk !== undefined && !chunk.startsWith(": ping"); chunk = (await reader.read()).value) early.push(chunk);
    const next = async () => early.shift() ?? (await reader.read()).value;
    const end = async () => {
      leave.abort();
      const events: Signal[] = [];
      for (let chunk = await next(); chunk !== undefined; chunk = await next()) {
        const event = parse(chunk);
        if (event?.type === "changed") events.push(event);
      }
      return events;
    };
    return { next, end };
  };
}

test("the tab that made a change does not get it back; the person's other tabs do", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const open = await streams(pageId, mara);
  const own = await open(`?account=${mara.id}&client=${a.tag}`),
    other = await open(`?account=${mara.id}&client=${crypto.randomUUID()}`),
    unnamed = await open(`?account=${mara.id}`);
  a.add("From this tab");
  await a.sync();
  const [mine, ...others] = await Promise.all([own, other, unnamed].map((stream) => stream.end()));
  assert.deepEqual(mine, [{ type: "changed", from: a.tag }]);
  for (const [signal] of others) assert.ok(signal.update);
});

test("while the access check is late the stream carries no content, afterwards it does again", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.now() });
  const pageId = await create();
  const stream = await (await streams(pageId, ben))(`?account=${ben.id}`);
  const change = { update: "AAA=", generation: "g" };
  try {
    signalBoard(pageId, { type: "changed", from: "in time" }, undefined, change);
    t.mock.timers.tick(15_000);
    signalBoard(pageId, { type: "changed", from: "late" }, undefined, change);
    for (let chunk = await stream.next(); chunk !== ": ping\n\n"; chunk = await stream.next()) {
      const event = parse(chunk ?? "");
      if (event?.from === "in time") assert.equal(event.update, change.update);
      if (event?.from === "late") assert.equal(event.update, undefined);
    }
    signalBoard(pageId, { type: "changed", from: "checked" }, undefined, change);
  } finally {
    const [signal] = await stream.end();
    assert.deepEqual(signal, { type: "changed", from: "checked", ...change });
  }
});

test("a stream nobody reads keeps a limited amount of content", async () => {
  const pageId = await create();
  const stream = await (await streams(pageId, ben))(`?account=${ben.id}`);
  const change = { update: "A".repeat(PUSH_LIMIT), generation: "g" };
  for (let i = 0; i < 40; i++) signalBoard(pageId, { type: "changed", from: String(i) }, undefined, change);
  const signals = await stream.end();
  assert.deepEqual(signals.map((signal) => signal.from), Array.from({ length: 40 }, (_, i) => String(i)));
  assert.ok(signals[0].update);
  assert.equal(signals[39].update, undefined);
  assert.ok(signals.reduce((sum, signal) => sum + (signal.update?.length ?? 0), 0) <= 5 * PUSH_LIMIT);
});

test("while a protected board asks for its unlock again, only bare signals wait", async (t) => {
  const { headers, unlocking } = await session(mara);
  const vault = createdResult(await command(unlocking, { action: "space.create", workspaceId: wid, name: "Vault" })).id;
  await command(unlocking, { action: "protection.set", spaceId: vault, password: "geheim-123" });
  const pageId = createdResult(await command(unlocking, { action: "page.create", workspaceId: wid, spaceId: vault, title: "Board", kind: "whiteboard" })).id;
  await command(unlocking, { action: "protection.page", pageId, protected: true });
  await command(unlocking, { action: "protection.unlock", spaceId: vault, password: "geheim-123" });
  const until = async (time: number) => await run("UPDATE space_unlocks SET until=? WHERE space_id=?", time, vault);
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: Date.now() });
  await until(Date.now() + 5000);
  const stream = await (await streams(pageId, mara, headers))(`?account=${mara.id}`);
  const change = { update: "A".repeat(PUSH_LIMIT), generation: "g" };
  signalBoard(pageId, { type: "changed", from: "open" }, undefined, { update: "AAA=", generation: "g" });
  await until(Date.now() + 3_600_000);
  t.mock.timers.tick(6000);
  for (let i = 0; i < 40; i++) signalBoard(pageId, { type: "changed", from: String(i) }, undefined, change);
  const events: Signal[] = [];
  while (events.length < 41) {
    const event = parse((await stream.next()) ?? "");
    if (event?.type === "changed") events.push(event);
  }
  assert.ok(events[0].update);
  assert.deepEqual(events.slice(1), Array.from({ length: 40 }, (_, i) => ({ type: "changed", from: String(i) })));
  signalBoard(pageId, { type: "changed", from: "unlocked" }, undefined, change);
  assert.deepEqual(await stream.end(), [{ type: "changed", from: "unlocked", ...change }]);
});

test("a stream opened with an API token carries no content", async () => {
  const { createApiToken } = await import("../modules/auth/api-tokens");
  const pageId = await create();
  const { token } = await createApiToken(ben, { name: "Script", scope: "read" });
  const { headers } = await session(ben);
  const change = { update: "AAA=", generation: "g" };
  for (const sent of [{}, headers]) {
    const stream = await (await streams(pageId, ben, { ...sent, Authorization: `Bearer ${token}` }))(`?account=${ben.id}`);
    signalBoard(pageId, { type: "changed", from: "tab" }, undefined, change);
    assert.deepEqual(await stream.end(), [{ type: "changed", from: "tab" }]);
  }
});

test("the stream carries content only for the account the board was opened with", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const open = await streams(pageId, ben);
  const named = await open(`?account=${ben.id}`),
    another = await open(`?account=${mara.id}`),
    older = await open("");
  a.add("For Ben");
  await a.sync();
  const [[signal], ...others] = await Promise.all([named, another, older].map((stream) => stream.end()));
  assert.ok(signal?.update);
  assert.equal(signal.generation, a.generation);
  for (const signals of others) assert.deepEqual(signals, [{ type: "changed", from: a.tag }]);
});

test("another process delivers the same change to its own listeners", async () => {
  const pageId = await create();
  const a = await browser(pageId);
  await a.sync();
  const b = await browser(pageId, ben);
  const before = bus.length;
  a.add("Across processes");
  await a.sync();
  const messages = bus.slice(before).filter((message) => message.t === "board");
  assert.equal(messages.length, 1);
  const { data: message } = z.object({ k: z.literal("signal"), payload: z.unknown() }).safeParse(messages[0].p);
  assert.deepEqual(message?.payload, { type: "changed", from: a.tag }, "an instance of the version before passes the payload on to every stream");
  const { changed, stop } = listen(pageId);
  try {
    process.emit("message", { ...messages[0], o: "another-process" }, undefined);
    const [signal] = changed();
    assert.equal(applyPushedChange(b.doc, b.generation, signal), true);
    assert.deepEqual(b.items.toJSON(), a.items.toJSON());
  } finally {
    stop();
  }
});

test("who loses access gets no content as soon as the change of rights is seen", async () => {
  const cara = await user("Cara");
  await run("INSERT INTO members VALUES(?,?,?)", wid, cara.id, "editor");
  const pageId = await create();
  const stream = await (await streams(pageId, cara))(`?account=${cara.id}`);
  const change = { update: "AAA=", generation: "g" };
  signalBoard(pageId, { type: "changed", from: "member" }, undefined, change);
  await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, cara.id);
  await tick();
  signalBoard(pageId, { type: "changed", from: "outsider" }, undefined, change);
  const signals: Signal[] = [];
  for (let chunk = await stream.next(); chunk !== undefined; chunk = await stream.next()) {
    const event = parse(chunk);
    if (event?.type === "changed") signals.push(event);
  }
  assert.deepEqual(signals, [{ type: "changed", from: "member", ...change }, { type: "changed", from: "outsider" }]);
});

test("a check after a change of rights reads them again, also what another process changed", { skip: onPostgres }, async (t) => {
  const dan = await user("Dan");
  await run("INSERT INTO members VALUES(?,?,?)", wid, dan.id, "editor");
  const pageId = await create();
  const open = await streams(pageId, dan);
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  await withReadMemo(async () => {
    const stream = await open(`?account=${dan.id}`);
    await tick();
    await requirePage(dan, pageId);
    const database = await one<{ file: string }>("SELECT file FROM pragma_database_list WHERE name='main'");
    const other = new DatabaseSync(String(database?.file));
    other.prepare("DELETE FROM members WHERE workspace_id=? AND user_id=?").run(wid, dan.id);
    other.close();
    await requirePage(dan, pageId);
    process.emit("message", { fp: "bus", t: "workspace", o: "another-process", p: { trees: ["*"], people: [], pages: [] } }, undefined);
    await tick();
    t.mock.timers.tick(2 * RECHECK_MS);
    let chunk = await stream.next();
    while (chunk !== undefined && !chunk.startsWith(": ping")) chunk = await stream.next();
    assert.equal(chunk, undefined);
  });
});

test("many changes of rights in a row cost an open board one check", async (t) => {
  const pageId = await create();
  const open = await streams(pageId, ben);
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const stream = await open(`?account=${ben.id}`);
  const change = { update: "AAA=", generation: "g" };
  await tick();
  for (let i = 0; i < 20; i++) {
    await run("UPDATE members SET role=? WHERE workspace_id=? AND user_id=?", i % 2 ? "editor" : "viewer", wid, ben.id);
    await tick();
  }
  signalBoard(pageId, { type: "changed", from: "unchecked" }, undefined, change);
  t.mock.timers.tick(2 * RECHECK_MS);
  const chunks: string[] = [];
  const until = async (found: (chunk: string) => boolean) => {
    for (;;) {
      const chunk = (await stream.next()) ?? "";
      chunks.push(chunk);
      if (found(chunk)) return;
    }
  };
  await until((chunk) => chunk.startsWith(": ping"));
  signalBoard(pageId, { type: "changed", from: "checked" }, undefined, change);
  t.mock.timers.tick(2 * RECHECK_MS);
  await until((chunk) => parse(chunk)?.from === "checked");
  await stream.end();
  assert.equal(chunks.filter((chunk) => chunk.startsWith(": ping")).length, 1);
  const signals = chunks.map(parse).filter((event) => event?.type === "changed");
  assert.deepEqual(signals, [{ type: "changed", from: "unchecked" }, { type: "changed", from: "checked", ...change }]);
});

test("who loses access while the board opens gets no content", async (t) => {
  const eve = await user("Eve");
  await run("INSERT INTO members VALUES(?,?,?)", wid, eve.id, "editor");
  const pageId = await create();
  const open = await streams(pageId, eve);
  let removed = false;
  t.after(
    beforeStatements(async (statement) => {
      if (removed || !statement.startsWith('select 1 from "pages"')) return;
      removed = true;
      await run("DELETE FROM members WHERE workspace_id=? AND user_id=?", wid, eve.id);
      await tick();
    }),
  );
  const stream = await open(`?account=${eve.id}`);
  assert.ok(removed);
  signalBoard(pageId, { type: "changed", from: "after" }, undefined, { update: "AAA=", generation: "g" });
  assert.deepEqual(await stream.end(), []);
});

test("a check still running when the board closes leaves the board opened next alone", async (t) => {
  const pageId = await create();
  const open = await streams(pageId, ben);
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const first = await open(`?account=${ben.id}`);
  await tick();
  const move = async (role: string) => {
    await run("UPDATE members SET role=? WHERE workspace_id=? AND user_id=?", role, wid, ben.id);
    await tick();
  };
  await move("viewer");
  const reached = Promise.withResolvers<undefined>(),
    gate = Promise.withResolvers<undefined>();
  let checks = 0,
    held = false;
  t.after(
    beforeStatements(async (statement) => {
      if (statement.includes('"members"')) checks++;
      if (held) return;
      held = true;
      reached.resolve(undefined);
      await gate.promise;
    }),
  );
  t.mock.timers.tick(2 * RECHECK_MS);
  await reached.promise;
  await move("editor");
  await first.end();
  const second = await open(`?account=${ben.id}`);
  gate.resolve(undefined);
  for (let i = 0; i < 20; i++) await one("SELECT 1").then(() => new Promise(setImmediate));
  checks = 0;
  t.mock.timers.tick(2 * RECHECK_MS);
  for (let i = 0; i < 20; i++) await one("SELECT 1").then(() => new Promise(setImmediate));
  assert.equal(checks, 0);
  const change = { update: "AAA=", generation: "g" };
  signalBoard(pageId, { type: "changed", from: "later" }, undefined, change);
  assert.deepEqual(await second.end(), [{ type: "changed", from: "later", ...change }]);
});
