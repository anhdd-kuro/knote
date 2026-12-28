import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { sharpModule } from "@/modules/platform/sharp-module";
import { CONTENT_HEADER } from "@/modules/shared/offline-keys";
import { contentKey, contentSource, type StoredContent } from "@/modules/platform/storage";
import { FILE_CACHE_CONTROL, fileResponse, tagNamed } from "./file-response";
import { asksForThumb, FILE_THUMB_HEIGHT, FILE_THUMB_WIDTH } from "./file-thumb-url";
import { MAX_REQUEST_VIEW_PIXELS } from "./image-view-render";

const ENCODER = 1;
const RUNNING = 2;
const WAITING = 256;
const CACHE_BYTES = 64 * 1024 * 1024;
const UNDRAWABLE = 5000;
const MIN_SOURCE_BYTES = 100_000;
const MAX_SOURCE_BYTES = 32_000_000;
const MAX_WHOLE_PIXELS = 20_000_000;
const MAX_THUMB_BYTES = 1024 * 1024;
const DRAWABLE = /^image\/(png|jpeg|webp)$/;

type StoredPicture = { id: string; name: string; mime: string; content_key: string };
type Thumb = { bytes: Uint8Array<ArrayBuffer>; mime: "image/jpeg" | "image/webp" };
type Drawing = { wanted: number; result: Promise<Thumb | null> };
type Thumbs = { cache: Map<string, Thumb>; bytes: number; undrawable: Set<string>; drawing: Map<string, Drawing>; running: number; waiting: (() => void)[] };
declare global {
  var flowplanFileThumbs: Thumbs | undefined;
}
const thumbs = (): Thumbs => (globalThis.flowplanFileThumbs ??= { cache: new Map(), bytes: 0, undrawable: new Set(), drawing: new Map(), running: 0, waiting: [] });

function kept(key: string) {
  const { cache } = thumbs();
  const thumb = cache.get(key);
  if (!thumb) return null;
  cache.delete(key);
  cache.set(key, thumb);
  return thumb;
}

function keep(key: string, thumb: Thumb) {
  const t = thumbs();
  t.cache.set(key, thumb);
  t.bytes += thumb.bytes.length;
  for (const [oldest, { bytes }] of t.cache) {
    if (t.bytes <= CACHE_BYTES) break;
    t.cache.delete(oldest);
    t.bytes -= bytes.length;
  }
}

function rememberUndrawable(key: string) {
  const { undrawable } = thumbs();
  undrawable.add(key);
  for (const oldest of undrawable) {
    if (undrawable.size <= UNDRAWABLE) break;
    undrawable.delete(oldest);
  }
}

export function animatedPng(bytes: Buffer) {
  if (bytes.length < 8 || bytes.readUInt32BE(0) !== 0x89504e47) return false;
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) {
    const type = bytes.toString("latin1", at + 4, at + 8);
    if (type === "acTL") return true;
    if (type === "IDAT") return false;
  }
  return false;
}

async function smallPicture(sharp: NonNullable<Awaited<ReturnType<typeof sharpModule>>>, bytes: Buffer, mime: string): Promise<Thumb | null> {
  try {
    if (animatedPng(bytes)) return null;
    const picture = sharp(bytes, { limitInputPixels: MAX_REQUEST_VIEW_PIXELS, failOn: "error" });
    const { format, pages = 1, isProgressive, width, height } = await picture.metadata();
    if (`image/${format}` !== mime || pages > 1) return null;
    const decodedWhole = isProgressive || format === "webp";
    if (decodedWhole && width * height > MAX_WHOLE_PIXELS) return null;
    const small = picture.autoOrient().resize({ width: FILE_THUMB_WIDTH, height: FILE_THUMB_HEIGHT, fit: "outside", withoutEnlargement: true });
    const jpeg = format === "jpeg";
    const drawn = await (jpeg ? small.jpeg({ quality: 80 }) : small.webp({ quality: 80 })).toBuffer();
    return drawn.length < bytes.length && drawn.length <= MAX_THUMB_BYTES ? { bytes: new Uint8Array(drawn), mime: jpeg ? "image/jpeg" : "image/webp" } : null;
  } catch {
    return null;
  }
}

async function drawableSource(key: string, file: StoredPicture) {
  try {
    const path = await contentSource(file);
    const { size } = await stat(path);
    if (size >= MIN_SOURCE_BYTES && size <= MAX_SOURCE_BYTES) return path;
    rememberUndrawable(key);
  } catch {}
  return null;
}

async function storedBytes(path: string) {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

async function draw(key: string, path: string, mime: string) {
  const sharp = await sharpModule();
  const bytes = sharp && (await storedBytes(path));
  if (!bytes) return null;
  const thumb = await smallPicture(sharp, bytes, mime);
  if (thumb) keep(key, thumb);
  else rememberUndrawable(key);
  return thumb;
}

async function inTurn(work: () => Promise<Thumb | null>) {
  const t = thumbs();
  if (t.running < RUNNING) t.running++;
  else await new Promise<void>((resolve) => t.waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = t.waiting.shift();
    if (next) next();
    else t.running--;
  }
}

function startDrawing(key: string, file: StoredPicture) {
  const { drawing } = thumbs();
  const started: Drawing = { wanted: 1, result: Promise.resolve(null) };
  drawing.set(key, started);
  const done = () => {
    if (drawing.get(key) === started) drawing.delete(key);
  };
  const draws = async () => {
    const path = await drawableSource(key, file);
    if (!path || thumbs().waiting.length >= WAITING) return null;
    return await inTurn(async () => {
      if (started.wanted > 0) return await draw(key, path, file.mime);
      done();
      return null;
    });
  };
  started.result = draws().finally(done);
  return started;
}

async function drawn(key: string, file: StoredPicture, signal: AbortSignal): Promise<Thumb | null> {
  const known = thumbs().drawing.get(key);
  if (known) known.wanted++;
  const drawing = known ?? startDrawing(key, file);
  const left = Promise.withResolvers<null>();
  const leave = () => {
    drawing.wanted--;
    left.resolve(null);
  };
  signal.addEventListener("abort", leave, { once: true });
  try {
    return await Promise.race([drawing.result, left.promise]);
  } finally {
    signal.removeEventListener("abort", leave);
  }
}

const GONE = 499;

async function thumbResponse(req: Request, file: StoredPicture): Promise<Response> {
  if (!DRAWABLE.test(file.mime)) return await fileResponse(req, file);
  const key = [file.content_key, file.mime, `${FILE_THUMB_WIDTH}x${FILE_THUMB_HEIGHT}`, ENCODER].join("\n");
  if (thumbs().undrawable.has(key)) return await fileResponse(req, file);
  const tag = `"t-${createHash("sha256").update(`${key}\n${file.name}`).digest("base64url").slice(0, 27)}"`;
  const headers = {
    "Cache-Control": FILE_CACHE_CONTROL,
    ETag: tag,
    "Accept-Ranges": "none",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (tagNamed(req.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers });
  if (req.signal.aborted) return new Response(null, { status: GONE });
  const thumb = kept(key) ?? (await drawn(key, file, req.signal));
  if (req.signal.aborted) return new Response(null, { status: GONE });
  if (!thumb) return await fileResponse(req, file);
  const name = `${file.name.replace(/\.[a-z0-9]{2,5}$/i, "")}-${FILE_THUMB_WIDTH}.${thumb.mime === "image/jpeg" ? "jpg" : "webp"}`;
  return new Response(req.method === "HEAD" ? null : thumb.bytes, {
    headers: {
      ...headers,
      "Content-Type": thumb.mime,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Content-Length": String(thumb.bytes.length),
    },
  });
}

export async function shownFileResponse(req: Request, stored: Omit<StoredPicture, "content_key"> & StoredContent) {
  const file = { ...stored, content_key: stored.content_key === undefined ? await contentKey(stored.id) : stored.content_key || stored.id };
  const response = await (asksForThumb(new URL(req.url, "http://localhost").search) ? thumbResponse(req, file) : fileResponse(req, file));
  response.headers.set(CONTENT_HEADER, createHash("sha256").update(file.content_key).digest("base64url").slice(0, 27));
  return response;
}
