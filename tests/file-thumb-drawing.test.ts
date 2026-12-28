import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import sharp from "sharp";
import { rejectionStatus } from "./helpers/rejection";
import { within } from "./helpers/within";

const dir = mkdtempSync(join(tmpdir(), "flowplan-thumb-drawing-"));
process.env.FLOWPLAN_DATA_DIR = dir;
process.env.APP_URL = "https://app.example.org";
const { animatedPng, shownFileResponse } = await import("../modules/files/file-thumb-response");
const { asksForThumb, fileThumbUrl } = await import("../modules/files/file-thumb-url");
const uploads = join(dir, "uploads");
mkdirSync(uploads, { recursive: true });

type Picture = { id: string; name: string; mime: string; content_key: string | null };
const put = (key: string, bytes: Buffer) => writeFileSync(join(uploads, key), bytes);
function picture(bytes: Buffer | null, mime = "image/jpeg", name = "Foto.jpg"): Picture {
  const id = randomUUID();
  if (bytes) put(id, bytes);
  return { id, name, mime, content_key: null };
}
async function ask(file: Picture, query = "?w=640", init: RequestInit = {}) {
  const answer = await shownFileResponse(new Request(`https://app.example.org/api/files/${file.id}${query}`, init), file);
  const bytes = await answer.arrayBuffer();
  return new Response(bytes.byteLength ? bytes : null, { status: answer.status, headers: answer.headers });
}
const body = async (response: Response) => Buffer.from(await response.arrayBuffer());
const small = (response: Response) => response.headers.get("etag")?.startsWith('"t-');
const state = () => {
  const t = globalThis.flowplanFileThumbs;
  assert.ok(t);
  return t;
};
async function queued() {
  while (!state().waiting.length) await new Promise((resolve) => setImmediate(resolve));
}
beforeEach(() => {
  globalThis.flowplanFileThumbs = { cache: new Map(), bytes: 0, undrawable: new Set(), drawing: new Map(), running: 0, waiting: [] };
});
const noise = (width: number, height: number) => sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } });
const photo = await noise(1600, 1200).jpeg().toBuffer();
const blocks = async (width: number, height: number) => sharp(await noise(width / 10, height / 10).png().toBuffer()).resize(width, height, { kernel: "nearest" });

const odd = ["?w=%36%34%30", "?%77=640", "?W=640", "?w=640&w=640", "?w=640&", "?&w=640", "?w=0640", "?v=1&w=640&v=2"];

async function sentAsStored(file: Picture, bytes: Buffer) {
  const answer = await ask(file);
  assert.equal(answer.status, 200);
  const original = await ask(file, "");
  assert.deepEqual([...answer.headers], [...original.headers]);
  assert.ok(bytes.equals(await body(answer)));
}

test("only the plain address of a file gets a small picture", () => {
  assert.equal(fileThumbUrl("/api/files/a"), "/api/files/a?w=640");
  assert.equal(fileThumbUrl("/api/share/t/files/a"), "/api/share/t/files/a?w=640");
  for (const url of ["", "/api/files/a?fileVersion=v", "/api/files/a/preview", "blob:https://app.example.org/1", "https://elsewhere.example/api/files/a"]) assert.equal(fileThumbUrl(url), url);
  for (const query of ["?w=640", "?w=640&v=2", "?v=2&w=640"]) assert.ok(asksForThumb(query), query);
  for (const query of ["", "?w=360", "?w=99999", "?w=640&crop=0,0,1,1", "?w=640&rotate=90", "?w=640&flip=h", "?w=640&fileVersion=v", "?w=640&download=1", ...odd]) assert.ok(!asksForThumb(query), query);
});

test("a small picture is protected like the original and answers HEAD, Range and If-None-Match", async () => {
  const file = picture(photo);
  const answer = await ask(file),
    original = await ask(file, "");
  for (const name of ["cache-control", "x-content-type-options", "content-security-policy", "cross-origin-resource-policy"]) assert.equal(answer.headers.get(name), original.headers.get(name), name);
  assert.equal(answer.headers.get("content-type"), "image/jpeg");
  assert.equal(answer.headers.get("content-disposition"), "inline; filename*=UTF-8''Foto-640.jpg");
  const bytes = await body(answer);
  assert.equal(answer.headers.get("content-length"), String(bytes.length));
  assert.ok(bytes.length < photo.length);

  const head = await ask(file, "?w=640", { method: "HEAD" });
  assert.deepEqual([...head.headers], [...answer.headers]);
  assert.equal((await body(head)).length, 0);

  const part = await ask(file, "?w=640", { headers: { Range: "bytes=0-9" } });
  assert.equal(part.status, 200);
  assert.equal(part.headers.get("accept-ranges"), "none");
  assert.ok(bytes.equals(await body(part)));

  const tag = answer.headers.get("etag") ?? "",
    originalTag = original.headers.get("etag") ?? "";
  const same = await ask(file, "?w=640", { headers: { "If-None-Match": tag } });
  assert.equal(same.status, 304);
  assert.equal(same.headers.get("etag"), tag);
  assert.equal((await ask(file, "?w=640", { headers: { "If-None-Match": originalTag } })).status, 200);
  assert.equal((await ask(file, "", { headers: { "If-None-Match": tag } })).status, 200);
});

test("a renamed or replaced file gets another tag", async () => {
  const file = picture(photo);
  const first = (await ask(file)).headers.get("etag");
  const renamed = await ask({ ...file, name: "Strand.jpg" });
  assert.notEqual(renamed.headers.get("etag"), first);
  assert.match(renamed.headers.get("content-disposition") ?? "", /Strand-640\.jpg$/);
  const key = randomUUID();
  put(key, await noise(1200, 1600).jpeg().toBuffer());
  const replaced = await ask({ ...file, content_key: key }, "?w=640", { headers: { "If-None-Match": first ?? "" } });
  assert.equal(replaced.status, 200);
  assert.deepEqual(await sharp(await body(replaced)).metadata().then(({ width, height }) => [width, height]), [640, 853]);
});

test("pictures that cannot be drawn well are sent as they are, with the original's headers", async (t) => {
  const frames = [await noise(400, 300).png().toBuffer(), await noise(400, 300).png().toBuffer()];
  const still = await noise(400, 300).png().toBuffer();
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8, 0);
  chunk.write("acTL", 4, "latin1");
  chunk.writeUInt32BE(2, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 16)), 16);
  const animated = Buffer.concat([still.subarray(0, 33), chunk, still.subarray(33)]);
  assert.ok(animatedPng(animated));
  assert.ok(!animatedPng(still));
  const cases: [string, Buffer, string][] = [
    ["animated WebP", await sharp(frames, { join: { animated: true } }).webp({ lossless: true }).toBuffer(), "image/webp"],
    ["animated PNG", animated, "image/png"],
    ["over 40 megapixels", await (await blocks(8200, 5000)).jpeg().toBuffer(), "image/jpeg"],
    ["progressive over 20 megapixels", await (await blocks(5600, 3800)).jpeg({ progressive: true }).toBuffer(), "image/jpeg"],
    ["WebP over 20 megapixels", await (await blocks(5600, 3800)).webp({ quality: 50, effort: 0 }).toBuffer(), "image/webp"],
    ["cut off", photo.subarray(0, photo.length / 2), "image/jpeg"],
    ["not a picture", randomBytes(200_000), "image/png"],
    ["JPEG under another type", photo, "image/png"],
    ["very tall", await noise(700, 20_000).jpeg().toBuffer(), "image/jpeg"],
    ["very long", await noise(20_000, 700).jpeg().toBuffer(), "image/jpeg"],
    ["over 32 MB", Buffer.concat([photo, Buffer.alloc(32_000_000)]), "image/jpeg"],
    ["SVG under another type", Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><!--${"x".repeat(120_000)}--></svg>`), "image/png"],
  ];
  for (const [name, bytes, mime] of cases)
    await t.test(name, async () => {
      assert.ok(bytes.length > 100_000, `${bytes.length}`);
      const file = picture(bytes, mime);
      await sentAsStored(file, bytes);
      assert.equal(state().undrawable.size, 1);
      put(file.id, photo);
      assert.ok(!small(await ask(file)), "not tried again");
      const part = await ask(file, "?w=640", { headers: { Range: "bytes=0-9" } });
      assert.equal(part.status, 206);
      const tag = part.headers.get("etag") ?? "";
      assert.equal((await ask(file, "?w=640", { headers: { "If-None-Match": tag } })).status, 304);
      assert.equal((await body(await ask(file, "?w=640", { method: "HEAD" }))).length, 0);
    });
});

test("small files and other types are sent as they are", async () => {
  const little = await noise(150, 150).jpeg().toBuffer();
  await sentAsStored(picture(little), little);
  assert.equal(state().undrawable.size, 1);
  const gif = await noise(700, 500).gif().toBuffer();
  await sentAsStored(picture(gif, "image/gif"), gif);
  assert.equal(state().undrawable.size, 1);
});

test("a file that never gets a small picture does not wait for the drawings of others", async () => {
  const little = await noise(150, 150).jpeg().toBuffer();
  const files = Array.from({ length: 100 }, () => picture(little));
  const tag = (await ask(files[0], "")).headers.get("etag") ?? "";
  state().running = 2;
  state().waiting = [() => {}];
  const answers = await within(Promise.all([...files.map((file) => ask(file)), ask(picture(Buffer.concat([photo, Buffer.alloc(32_000_000)])))]), 5000, "the answers while both places are taken");
  assert.ok(answers.every((answer) => answer.status === 200 && !small(answer)));
  state().undrawable.clear();
  const same = await within(ask(files[0], "?w=640", { headers: { "If-None-Match": tag } }), 5000, "the 304 while both places are taken");
  assert.equal(same.status, 304);
  assert.equal(state().waiting.length, 1);
});

test("the small picture, the original and their 304 name the same content", async () => {
  const file = picture(photo);
  const mark = (answer: Response) => answer.headers.get("x-flowplan-content");
  const answers = [await ask(file), await ask(file, "")];
  for (const query of ["?w=640", ""]) answers.push(await ask(file, query, { headers: { "If-None-Match": answers[query ? 0 : 1].headers.get("etag") ?? "" } }));
  assert.deepEqual(answers.map(({ status }) => status), [200, 200, 304, 304]);
  assert.match(mark(answers[0]) ?? "", /^[\w-]{27}$/);
  assert.equal(new Set(answers.map(mark)).size, 1);
  assert.equal(mark(await ask({ ...file, name: "Strand.jpg" })), mark(answers[0]));
  const key = randomUUID();
  put(key, photo);
  for (const query of ["?w=640", ""]) assert.notEqual(mark(await ask({ ...file, content_key: key }, query)), mark(answers[0]));
});

test("a file that could not be read is tried again", async () => {
  const file = picture(null);
  await assert.rejects(ask(file), (cause) => rejectionStatus(cause) === 404);
  assert.equal(state().undrawable.size, 0);
  put(file.id, photo);
  assert.ok(small(await ask(file)));
});

test("with a full queue the original is sent at once", async () => {
  const file = picture(photo);
  state().running = 2;
  state().waiting = Array.from({ length: 256 }, () => () => {});
  await sentAsStored(file, photo);
  assert.equal(state().undrawable.size, 0);
  state().running = 0;
  state().waiting = [];
  assert.ok(small(await ask(file)));
});

test("a drawing nobody waits for any more is dropped before it starts", async () => {
  const file = picture(photo);
  state().running = 2;
  const gone = new AbortController();
  const left = ask(file, "?w=640", { signal: gone.signal });
  await within(queued(), 5000, "the drawing waits");
  gone.abort();
  assert.equal((await left).status, 499);
  state().waiting.shift()?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([state().running, state().drawing.size, state().cache.size, state().undrawable.size], [1, 0, 0, 0]);
  assert.ok(small(await ask(file)));
});

test("requests for the same picture share one drawing, also when one of them leaves", async () => {
  const file = picture(photo);
  state().running = 2;
  const gone = new AbortController();
  const answers = [ask(file, "?w=640", { signal: gone.signal }), ask(file), ask(file)];
  await within(queued(), 5000, "the drawing waits");
  assert.deepEqual([state().waiting.length, state().drawing.size], [1, 1]);
  gone.abort();
  state().waiting.shift()?.();
  const [left, ...others] = await Promise.all(answers);
  assert.equal(left.status, 499);
  for (const answer of others) assert.ok(small(answer));
  assert.equal(state().cache.size, 1);
});

test("the memory for small pictures and for undrawable ones is bounded", async () => {
  const limit = 64 * 1024 * 1024;
  state().cache.set("old", { bytes: new Uint8Array(limit), mime: "image/jpeg" });
  state().bytes = limit;
  await ask(picture(photo));
  assert.ok(!state().cache.has("old"));
  assert.equal(state().bytes, [...state().cache.values()].reduce((sum, { bytes }) => sum + bytes.length, 0));
  for (let i = 0; i < 5000; i++) state().undrawable.add(String(i));
  await ask(picture(randomBytes(200_000)));
  assert.equal(state().undrawable.size, 5000);
  assert.ok(!state().undrawable.has("0"));
});

test("a small picture carries no camera data and no place", async () => {
  const marked = await noise(1600, 1200)
    .withExif({ IFD0: { Make: "Testkamera", Orientation: "6" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "52/1 31/1 0/1" } })
    .jpeg()
    .toBuffer();
  assert.ok((await sharp(marked).metadata()).exif);
  assert.ok(marked.includes("Testkamera"));
  const bytes = await body(await ask(picture(marked)));
  const { exif, xmp, iptc, orientation } = await sharp(bytes).metadata();
  assert.deepEqual([exif, xmp, iptc, orientation], [undefined, undefined, undefined, undefined]);
  assert.ok(!bytes.includes("Testkamera"));
});

test("a Display P3 photo keeps its colours", async () => {
  const colours = [[200, 60, 50], [60, 170, 80], [50, 80, 190], [225, 180, 150]];
  const patches = await Promise.all(colours.map(async ([r, g, b], i) => ({ input: await sharp({ create: { width: 400, height: 1200, channels: 3, background: { r, g, b } } }).png().toBuffer(), left: i * 400, top: 0 })));
  const grain = { input: await noise(1600, 300).png().toBuffer(), left: 0, top: 0 };
  const wide = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#000" } }).composite([...patches, grain]).withIccProfile("p3").jpeg({ quality: 95 }).toBuffer();
  assert.ok((await sharp(wide).metadata()).icc);
  const raw = await sharp(wide, { ignoreIcc: true }).extract({ left: 200, top: 900, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(Math.abs(raw[0] - 200) > 5, "the stored numbers differ from sRGB");
  const bytes = await body(await ask(picture(wide)));
  for (const [i, colour] of colours.entries()) {
    const pixel = await sharp(bytes).extract({ left: i * 160 + 80, top: 360, width: 1, height: 1 }).raw().toBuffer();
    for (const [channel, value] of colour.entries()) assert.ok(Math.abs(pixel[channel] - value) <= 4, `${colour.join()} is ${[...pixel].join()}`);
  }
});
