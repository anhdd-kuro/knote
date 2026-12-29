import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import type { Row } from "../../modules/shared/types";

type FetchEvent = { request: Request; respondWith: (answer: Promise<Response>) => void };
type WorkerMessage = { data: { type: string }; ports?: readonly { postMessage: (message: boolean) => void }[] };
type SyncEvent = { tag: string; waitUntil: (work: Promise<void>) => void };
type WorkerEvent = FetchEvent | WorkerMessage | SyncEvent;
const SETTINGS = "flowplan-settings";
const ORIGIN = "https://flowplan.test";
class WorkerRequest extends Request {
  constructor(input: string, init?: RequestInit) {
    super(new URL(input, ORIGIN), init);
  }
}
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
        const { status, statusText, headers } = response;
        const body = await response.arrayBuffer();
        entries.set(keyOf(key), new Response(body, { status, statusText, headers }));
      },
      delete: async (key: string | Request) => entries.delete(keyOf(key)),
      keys: async () => [...entries.keys()].map((url) => ({ url })),
    };
  };
  const caches = {
    open: async (name: string) => open(name),
    match: async (key: string | Request) => [...stores.values()].find((entries) => entries.has(keyOf(key)))?.get(keyOf(key))?.clone(),
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
  };
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const self = { location: { origin: ORIGIN }, navigator: {}, clients: { matchAll: async () => [] }, addEventListener: (type: string, listener: (event: WorkerEvent) => void) => listeners.set(type, listener) };
  const answer = async (input: Request | string, init?: RequestInit) => Object.defineProperty(await network(input instanceof Request ? input : new WorkerRequest(input, init)), "type", { value: "basic" });
  runInNewContext(readFileSync("public/sw.js", "utf8"), { self, URL, URLSearchParams, Request: WorkerRequest, Response, caches, fetch: answer, console });
  const use = async (userId: string | null) => {
    stores.clear();
    if (userId) await open(SETTINGS).put("/__flowplan-offline", Response.json({ user: userId }));
    listeners.get("message")?.({ data: { type: "flowplan-offline" } });
  };
  return {
    caches,
    use,
    message: (event: WorkerMessage) => listeners.get("message")?.(event),
    refresh: async () => {
      const work: Promise<void>[] = [];
      listeners.get("periodicsync")?.({ tag: "flowplan-offline", waitUntil: (done) => work.push(done) });
      await Promise.all(work);
    },
    fetch: async (request: Request) => {
      let answered: Promise<Response> | undefined;
      listeners.get("fetch")?.({ request, respondWith: (response) => (answered = response) });
      return await (answered ?? network(request));
    },
    copy: async (pageId: string): Promise<Row[] | null> => {
      const kept = await caches.match(`/api/pages/${pageId}`);
      return kept ? (await kept.json()).rows : null;
    },
  };
}
