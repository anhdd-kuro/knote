// What an import from Notion's API already read (#1819). Notion allows three
// requests a second, so a large workspace takes half an hour and more; a
// restart of the server or an outage of Notion used to throw all of it
// away. The answers and files are now kept in data/tmp/notion-read, one
// folder per person and token, and the next import with the same token
// takes them from there instead of asking again: it goes on where the last
// one stopped, also with another choice of pages.
//
// The folder is named by the person's id and a digest of the token, which
// itself is random and never written. The
// folder goes when an import completes or is cancelled, and a day after the
// last thing was added to it (sweepNotionKept). In cluster mode it is on the
// instance that ran the import: on another one everything is read again.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import type { JsonValue } from "@/modules/shared/json-value";

export const NOTION_KEPT_MS = 24 * 3_600_000;
const root = () => resolve(process.env.FLOWPLAN_DATA_DIR || "./data", "tmp", "notion-read");
const digest = (...parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const requestBody = z.record(z.string(), z.unknown());
const signedFile = z.object({ url: z.string(), expiry_time: z.string() });

export type NotionItem = Record<string, z.JSONType> & { created_time?: string; last_edited_time?: string };
export type KeptFile = { path: string; size: number; mime: string };
export type NotionKept = ReturnType<typeof notionKept>;

export function sweepNotionKept(now = Date.now()) {
  let names: string[];
  try {
    names = readdirSync(root());
  } catch {
    return;
  }
  for (const name of names)
    try {
      if (now - statSync(resolve(root(), name)).mtimeMs > NOTION_KEPT_MS) rmSync(resolve(root(), name), { recursive: true, force: true });
    } catch {
      /* gone meanwhile */
    }
}

export function notionKept(userId: string, token: string) {
  const dir = resolve(root(), `${userId.replace(/[^\w-]/g, "")}-${digest(token)}`);
  const fresh = (path: string) => {
    try {
      return Date.now() - statSync(path).mtimeMs < NOTION_KEPT_MS;
    } catch {
      return false;
    }
  };
  // Whole or not at all: the process may end while it writes. Keeping is a
  // help, no condition: a full disk does not stop the import here.
  const write = (path: string, data: string | Buffer) => {
    const part = `${path}.${randomUUID()}.part`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(part, data, { mode: 0o600 });
      renameSync(part, path);
      return true;
    } catch {
      rmSync(part, { force: true });
      return false;
    }
  };
  const read = <Kept>(path: string): Kept | null => {
    if (!fresh(path)) return null;
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch {
      return null;
    }
  };
  // The page size is left out: it may have shrunk on a slow answer, and the
  // cursor of the next page says where it goes on.
  const answerPath = <Body>(method: string, path: string, body: Body) => {
    const { page_size: _size, ...rest } = requestBody.safeParse(body).data ?? {};
    return resolve(dir, `${digest("answer", method, path, JSON.stringify(rest))}.json`);
  };
  // A file's address is signed anew with every answer; its path stays.
  const filePath = (url: string) => {
    const { host, pathname } = new URL(url);
    return resolve(dir, `${digest("file", host, pathname)}.bin`);
  };
  const file = (url: string): KeptFile | null => {
    try {
      const path = filePath(url);
      const meta = read<{ mime?: string }>(`${path}.json`);
      return meta && existsSync(path) ? { path, size: statSync(path).size, mime: String(meta.mime || "") } : null;
    } catch {
      return null;
    }
  };
  // An answer naming a file that was not downloaded yet is of no use once
  // the file's address has run out. Files in properties are not downloaded.
  const usable = (value: JsonValue | undefined): boolean => {
    if (Array.isArray(value)) return value.every(usable);
    if (!z.util.isObject(value)) return true;
    const signed = signedFile.safeParse(value).data;
    if (signed && !(Date.parse(signed.expiry_time) - Date.now() > 60_000) && !file(signed.url)) return false;
    return Object.entries(value).every(([key, part]) => key === "properties" || usable(part));
  };
  return {
    answer<Body>(method: string, path: string, body: Body) {
      const data = read<NotionItem>(answerPath(method, path, body));
      return data && usable(data) ? data : null;
    },
    keepAnswer<Body, Data>(method: string, path: string, body: Body, data: Data) {
      write(answerPath(method, path, body), JSON.stringify(data));
    },
    file,
    keepFile(url: string, data: Buffer, mime: string): KeptFile | null {
      const path = filePath(url);
      return write(path, data) && write(`${path}.json`, JSON.stringify({ mime })) ? { path, size: data.length, mime } : null;
    },
    drop: () => rmSync(dir, { recursive: true, force: true }),
  };
}
