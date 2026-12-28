import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { sharpModule } from "@/modules/platform/sharp-module";
import { contentKey, contentSource } from "@/modules/platform/storage";
import { FILE_CACHE_CONTROL, fileResponse, tagNamed } from "./file-response";
import { FILE_THUMB_WIDTH } from "./file-thumb-url";
import { MAX_REQUEST_VIEW_PIXELS } from "./image-view-render";

const ENCODER = 1;
const RUNNING = 2;
const WAITING = 256;
const CACHE_BYTES = 64 * 1024 * 1024;
const MIN_SOURCE_BYTES = 100_000;
const MAX_SOURCE_BYTES = 50_000_000;
const DRAWABLE = /^image\/(png|jpeg|webp)$/;

type StoredPicture = { id: string; name: string; mime: string; content_key?: string | null };
type Thumb = { bytes: Uint8Array<ArrayBuffer>; mime: "image/jpeg" | "image/webp" };
type Thumbs = { cache: Map<string, Thumb>; bytes: number; drawing: Map<string, Promise<Thumb | null>>; running: number; waiting: (() => void)[] };
declare global {
  var flowplanFileThumbs: Thumbs | undefined;
}
const thumbs = (): Thumbs => (globalThis.flowplanFileThumbs ??= { cache: new Map(), bytes: 0, drawing: new Map(), running: 0, waiting: [] });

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

async function draw(file: StoredPicture): Promise<Thumb | null> {
  try {
    const path = await contentSource(file);
    const { size } = await stat(path);
    if (size < MIN_SOURCE_BYTES || size > MAX_SOURCE_BYTES) return null;
    const sharp = await sharpModule();
    if (!sharp) return null;
    const picture = sharp(path, { limitInputPixels: MAX_REQUEST_VIEW_PIXELS, failOn: "error" });
    if (((await picture.metadata()).pages ?? 1) > 1) return null;
    const small = picture.autoOrient().resize({ width: FILE_THUMB_WIDTH, withoutEnlargement: true });
    const jpeg = file.mime === "image/jpeg";
    const drawn = await (jpeg ? small.jpeg({ quality: 80 }) : small.webp({ quality: 80 })).toBuffer();
    return drawn.length < size ? { bytes: new Uint8Array(drawn), mime: jpeg ? "image/jpeg" : "image/webp" } : null;
  } catch {
    return null;
  }
}

async function drawInTurn(key: string, file: StoredPicture) {
  const t = thumbs();
  if (t.running < RUNNING) t.running++;
  else await new Promise<void>((resolve) => t.waiting.push(resolve));
  try {
    const thumb = await draw(file);
    if (thumb) keep(key, thumb);
    return thumb;
  } finally {
    const next = t.waiting.shift();
    if (next) next();
    else t.running--;
  }
}

function drawnOnce(key: string, file: StoredPicture): Promise<Thumb | null> {
  const t = thumbs();
  const running = t.drawing.get(key);
  if (running) return running;
  if (t.waiting.length >= WAITING) return Promise.resolve(null);
  const drawing = drawInTurn(key, file).finally(() => t.drawing.delete(key));
  t.drawing.set(key, drawing);
  return drawing;
}

export async function fileThumbResponse(req: Request, file: StoredPicture): Promise<Response> {
  if (!DRAWABLE.test(file.mime)) return await fileResponse(req, file);
  const content = file.content_key === undefined ? await contentKey(file.id) : (file.content_key ?? file.id);
  const key = [content, file.mime, FILE_THUMB_WIDTH, ENCODER].join("\n");
  const tag = `"t-${createHash("sha256").update(`${key}\n${file.name}`).digest("base64url").slice(0, 27)}"`;
  const headers = {
    "Cache-Control": FILE_CACHE_CONTROL,
    ETag: tag,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
  };
  if (tagNamed(req.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers });
  const thumb = kept(key) ?? (await drawnOnce(key, file));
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
