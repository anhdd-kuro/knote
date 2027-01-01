import { tcpAddress } from "./helpers/tcp-address";
// The live channels' answer (modules/platform/event-stream.ts), written to a connection
// through the standalone HTTP adapter: a browser that left before the stream started, a
// device that no longer reads, and one that reads slowly but does.
import { after, test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { Server, request, type IncomingMessage, ServerResponse } from "node:http";
import { createAdaptorServer } from "@hono/node-server";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-event-stream-"));
const { eventStream, MAX_WAITING, MOST_WAITING, UNREAD_MS } = await import("../modules/platform/event-stream");
type EventStream = import("../modules/platform/event-stream").EventStream;
// A stream and what became of it.
function watched() {
  type Activity = { opened: number; closed: number; left: number; stream: EventStream | null };
  const seen: Activity = { opened: 0, closed: 0, left: 0, stream: null };
  const answer = (req: Request) =>
    eventStream(
      req,
      (stream) => {
        seen.opened++;
        seen.stream = stream;
        stream.send(`data: {"type":"ready"}\n\n`);
        return () => { seen.closed++; };
      },
      { headers: { "Referrer-Policy": "no-referrer" }, left: () => { seen.left++; } },
    );
  return { seen, answer };
}
const until = async (what: () => boolean, message: string) => {
  for (const deadline = Date.now() + 4000; Date.now() < deadline; ) {
    if (what()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(message);
};
// Also those of a test that failed half-way: an open one keeps the process.
const servers: Server[] = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));
async function serve(answer: (req: Request) => Response, checked: () => Promise<void> = async () => {}) {
  const piped: Promise<unknown>[] = [];
  const answers: ServerResponse[] = [];
  const server = createAdaptorServer({
    async fetch(req, { outgoing }) {
      if (!(outgoing instanceof ServerResponse)) throw new Error("Expected HTTP/1");
      answers.push(outgoing);
      piped.push(new Promise<void>((resolve, reject) => {
        outgoing.once("close", resolve);
        outgoing.once("error", reject);
      }).catch((error) => error));
      const signal = req.signal;
      await checked();
      return answer(new Request(req.url, { signal }));
    },
  });
  assert.ok(server instanceof Server);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = tcpAddress(server.address()).port;
  const open = () => {
    const req = request({ port, host: "127.0.0.1", agent: false });
    const response = new Promise<IncomingMessage>((r, failed) => req.on("response", r).on("error", failed));
    req.end();
    return { req, response };
  };
  return { open, piped, answers, close: () => new Promise((r) => (server.closeAllConnections(), server.close(r))) };
}

test("events arrive as they are sent; the browser closing ends it once", async () => {
  const { seen, answer } = watched();
  const server = await serve(answer);
  const { req, response } = server.open();
  const res = await response;
  assert.equal(res.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(res.headers["referrer-policy"], "no-referrer");
  let text = "";
  res.setEncoding("utf8").on("data", (d) => (text += d)).on("error", () => {});
  await until(() => text.includes("ready"), "the first event");
  seen.stream!.send(`data: {"type":"späť"}\n\n`);
  await until(() => text.includes("späť"), "the second event");
  assert.deepEqual([seen.closed, seen.left], [0, 0]);
  req.destroy();
  await until(() => seen.closed === 1 && seen.left === 1, "ended with the connection");
  assert.throws(() => seen.stream!.send("data: x\n\n"), "nobody is told any more");
  seen.stream!.stop();
  assert.deepEqual([seen.opened, seen.closed, seen.left], [1, 1, 1]);
  await server.close();
});

test("a browser that left while its rights were checked opens nothing", async () => {
  const { seen, answer } = watched();
  let checking = () => {},
    done = () => {};
  const started = new Promise<void>((r) => (checking = r));
  const server = await serve(answer, async () => {
    checking();
    await new Promise<void>((r) => (done = r));
  });
  const { req, response } = server.open();
  const disconnected = assert.rejects(response, { code: "ECONNRESET" });
  await started;
  req.destroy();
  await disconnected;
  await Promise.all(server.piped);
  done();
  await until(() => seen.left === 1, "its departure is known");
  assert.deepEqual([seen.opened, seen.closed], [0, 0]);
  await server.close();
});

test("the server ending it closes the answer and is no departure", async () => {
  const { seen, answer } = watched();
  const server = await serve(answer);
  const res = await server.open().response;
  const ended = new Promise((r) => res.on("end", r));
  res.resume();
  await until(() => !!seen.stream, "opened");
  seen.stream!.stop();
  await ended;
  assert.deepEqual([seen.closed, seen.left], [1, 0]);
  await server.close();
});

test("ended while it is being opened: what was registered is undone", async () => {
  let closed = 0;
  const response = eventStream(new Request("http://localhost/"), ({ send, stop }) => {
    send("data: gone\n\n");
    stop();
    return () => { closed++; };
  });
  assert.equal(await response.text(), "data: gone\n\n");
  assert.equal(closed, 1);
  assert.throws(() => eventStream(new Request("http://localhost/"), () => { throw new Error("refused"); }), /refused/);
});

test("a device that no longer reads is cut, its queue dropped – and hears of it when it is back", async (t) => {
  const { seen, answer } = watched();
  const server = await serve(answer);
  const { response } = server.open();
  const res = await response;
  // The connection stays, nobody reads.
  res.pause();
  const chunk = `data: ${"x".repeat(200_000)}\n\n`;
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let sent = 0;
  const send = async () => {
    seen.stream!.send(chunk);
    sent += chunk.length;
    await new Promise((r) => setImmediate(r));
  };
  // What the connection itself takes (its buffers, as large as the machine
  // makes them), then what waits here: more than MAX_WAITING, less than
  // MOST_WAITING.
  for (let since = performance.now(); performance.now() - since < 100; ) {
    if (!server.answers[0].writableNeedDrain) since = performance.now();
    if (server.answers[0].writableNeedDrain) await new Promise((r) => setImmediate(r));
    else await send();
  }
  for (let i = 0; i < 30; i++) await send();
  assert.equal(seen.closed, 0, "not for a moment's silence");
  mock.timers.tick(UNREAD_MS + 1);
  seen.stream!.send(": ping\n\n");
  assert.equal(seen.closed, 1, "cut after a long one");
  assert.throws(() => seen.stream!.send(": ping\n\n"));
  // Back: the connection ends, so the browser opens a new one.
  let got = 0;
  const ended = new Promise<void>((r) => res.on("close", r));
  res.on("error", () => {});
  res.on("data", (d: Buffer) => (got += d.length));
  res.resume();
  await ended;
  assert.ok(got < sent - MAX_WAITING, "what waited is gone");
  assert.deepEqual(await Promise.all(server.piped), [undefined], "no error in the server's log");
  await server.close();
});

test("one large event, and a slow but steady reader, are no reason", async (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { seen, answer } = watched();
  const reader = answer(new Request("http://localhost/")).body!.getReader();
  const large = `data: ${"x".repeat(3 * MAX_WAITING)}\n\n`;
  await reader.read();
  // Quiet for long, then several large ones at once (a big paste, the
  // catch-up of a long document).
  mock.timers.tick(10 * UNREAD_MS);
  seen.stream!.send(": ping\n\n");
  for (let i = 0; i < 3; i++) seen.stream!.send(large);
  assert.equal(seen.closed, 0);
  // Always more than the limit waiting, one event read now and then.
  for (let i = 0; i < 20; i++) {
    await reader.read();
    mock.timers.tick(UNREAD_MS - 1000);
    seen.stream!.send(large);
  }
  assert.equal(seen.closed, 0);
  mock.timers.tick(UNREAD_MS + 1);
  seen.stream!.send(": ping\n\n");
  assert.equal(seen.closed, 1, "it stopped reading");
});

test("read for ever more slowly than events come: what waits has an end", async () => {
  const { seen, answer } = watched();
  const reader = answer(new Request("http://localhost/")).body!.getReader();
  const event = `data: ${"x".repeat(100_000)}\n\n`;
  await reader.read();
  // One event of its own may be larger than all that may wait.
  seen.stream!.send(`data: ${"x".repeat(MOST_WAITING)}\n\n`);
  assert.equal(seen.closed, 0);
  await reader.read();
  // Three come while one is read.
  let sent = 0;
  while (!seen.closed && sent < 3 * MOST_WAITING) {
    for (let i = 0; i < 3 && !seen.closed; i++) {
      seen.stream!.send(event);
      sent += event.length;
    }
    if (!seen.closed) await reader.read();
  }
  assert.equal(seen.closed, 1);
  assert.ok(sent > MOST_WAITING && sent < 2 * MOST_WAITING, `cut after ${sent} bytes`);
  await assert.rejects(reader.read(), { name: "AbortError" });
});

test("every live channel is opened with it", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
  const own = files("app/api").filter((f) => /["']Content-Type["']:\s*["'`]text\/event-stream/i.test(readFileSync(f, "utf8")));
  assert.deepEqual(own, []);
});
