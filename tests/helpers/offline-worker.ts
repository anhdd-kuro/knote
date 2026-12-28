import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { Row } from "../../modules/shared/types";

type FetchEvent = { request: Request; respondWith: (answer: Promise<Response>) => void; waitUntil: (work: Promise<void>) => void };
type WorkerMessage = { data: { type: string }; ports?: { postMessage: (message: boolean) => void }[] };
const SETTINGS = "flowplan-settings";
const ORIGIN = "https://flowplan.test";
const keyOf = (key: string | Request) => new URL(key instanceof Request ? key.url : key, ORIGIN).href;

export type WorkerCaches = ReturnType<typeof installWorker>["caches"];
export function installWorker(network: (request: Request) => Promise<Response>) {
  const stores = new Map<string, Map<string, Response>>();
  const open = (name: string) => {
    const entries = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, entries);
    return {
      match: async (key: string | Request) => entries.get(keyOf(key))?.clone(),
      put: async (key: string | Request, response: Response) => {
        entries.set(keyOf(key), response);
      },
      delete: async (key: string | Request) => entries.delete(keyOf(key)),
      keys: async () => [...entries.keys()],
    };
  };
  const caches = {
    open: async (name: string) => open(name),
    match: async (key: string | Request) => [...stores.values()].find((entries) => entries.has(keyOf(key)))?.get(keyOf(key))?.clone(),
    keys: async () => [...stores.keys()],
  };
  const listeners = new Map<string, (event: FetchEvent | WorkerMessage) => void>();
  const self = { location: { origin: ORIGIN }, addEventListener: (type: string, listener: (event: FetchEvent | WorkerMessage) => void) => listeners.set(type, listener) };
  const answer = async (input: Request | string, init?: RequestInit) => Object.defineProperty(await network(input instanceof Request ? input : new Request(new URL(input, ORIGIN), init)), "type", { value: "basic" });
  const background: Promise<void>[] = [];
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, URL, URLSearchParams, Response, caches, fetch: answer, console });
  const use = async (userId: string | null) => {
    stores.clear();
    if (userId) await open(SETTINGS).put("/__flowplan-offline", Response.json({ user: userId }));
    listeners.get("message")?.({ data: { type: "flowplan-offline" } });
  };
  return {
    caches,
    use,
    settled: async () => {
      while (background.length) await background.shift();
    },
    message: (event: WorkerMessage) => listeners.get("message")?.(event),
    fetch: async (request: Request) => {
      let answered: Promise<Response> | undefined;
      listeners.get("fetch")?.({ request, respondWith: (response) => (answered = response), waitUntil: (work) => background.push(work) });
      return await (answered ?? network(request));
    },
    copy: async (pageId: string): Promise<Row[] | null> => {
      const kept = await caches.match(`/api/pages/${pageId}`);
      return kept ? (await kept.json()).rows : null;
    },
  };
}
