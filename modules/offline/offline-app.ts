// What public/sw.js does in a browser, for the iPhone and iPad app: its web
// view runs no service worker for an instance's address, so the page itself
// answers from the app's copy (modules/ui/offline-store.ts) once offline use is on.
// - Requests the copy holds (modules/offline/offline-kind.ts) go to the network first;
//   pages, records and files that arrive are kept, as the service worker
//   keeps them, and the copy answers when the network fails. While the app
//   shows its stored copy and has not reached the instance since (a server
//   that is down rather than no network), the copy answers first.
// - Pictures of the copy (<img src="/api/files/…">) that fail to load are
//   shown from it.
// The app's own files of a stored page load through the app's bridge
// (src/offline/loader.ts in flowplan-app), before any of this runs.
import { NO_COPY_HEADER, OFFLINE_HEADER, appRowsKeys, offlineKind } from "./offline-kind";
import {
  DATA_CACHE,
  OFFLINE_CHANGED,
  OFFLINE_MARKER,
  SETTINGS_CACHE,
  appOfflineBridge,
  appStore,
  type AppOfflineBridge,
  type OfflineCache,
  type OfflineStore,
} from "@/modules/ui/offline-store";
import { CONTENT_HEADER, originalOfSmall } from "@/modules/shared/offline-keys";

const ORIGINAL_TIMEOUT = 5 * 60_000;

export type AppOfflineFetch = {
  fetch: typeof fetch;
  // Pictures that failed (the error listener).
  image: (img: HTMLImageElement) => Promise<boolean>;
};

// The fetch that answers from the copy; `original` is the browser's.
export function appOfflineFetch(
  bridge: AppOfflineBridge,
  original: typeof fetch,
  origin: string,
  createUrl: (blob: Blob) => string = (blob) => URL.createObjectURL(blob),
): AppOfflineFetch & { reset: () => void } {
  const store: OfflineStore = appStore(bridge);
  // Whether offline use is on, asked once and again after every change.
  let enabled: Promise<boolean> | null = null;
  const on = () =>
    (enabled ??= store
      .open(SETTINGS_CACHE)
      .then((cache) => cache.match(OFFLINE_MARKER))
      .then((marker) => !!marker)
      .catch(() => false));
  const lookup = async (kind: "static" | "data", key: string) =>
    kind === "static" ? store.match(key) : (await store.open(DATA_CACHE)).match(key);
  const keep = async (key: string, response: Response) => {
    await (await store.open(DATA_CACHE)).put(key, response);
  };
  const failed = () => console.warn("Offline copy write failed");
  const drop = async (keys: string[]) => {
    const data = await store.open(DATA_CACHE);
    for (const key of keys) await data.delete(key);
  };

  const wanted = new Map<string, string>();
  let loads = Promise.resolve();
  const loadOriginal = async (data: OfflineCache, key: string, unmarked: Response | null) => {
    const tag = unmarked?.headers.get("ETag");
    let content: string | undefined, response: Response, body: Blob | null;
    do {
      content = wanted.get(key);
      response = await original(key, {
        cache: "no-store",
        credentials: "same-origin",
        headers: { [OFFLINE_HEADER]: "1", ...(!!tag && { "If-None-Match": tag }) },
        signal: AbortSignal.timeout(ORIGINAL_TIMEOUT),
      });
      body = response.ok ? await response.blob() : null;
    } while (wanted.get(key) !== content);
    if ((await data.match(key))?.headers.get(CONTENT_HEADER) || !(await on())) return;
    const mark = response.headers.get(CONTENT_HEADER);
    if (response.status === 304 && unmarked && mark) {
      const same = new Response(await unmarked.blob(), { headers: unmarked.headers });
      same.headers.set(CONTENT_HEADER, mark);
      await data.put(key, same);
      return;
    }
    if (!response.ok && ![403, 404, 410, 423].includes(response.status)) return;
    await data.delete(key);
    if (body && response.headers.get(NO_COPY_HEADER) !== "1") await data.put(key, new Response(body, { headers: response.headers }));
  };
  const currentOriginal = async (key: string, small: Response) => {
    const content = small.headers.get(NO_COPY_HEADER) === "1" ? "" : small.headers.get(CONTENT_HEADER);
    if (content === null) return;
    const running = wanted.has(key);
    wanted.set(key, content);
    if (running) return;
    try {
      const data = await store.open(DATA_CACHE);
      const kept = await data.match(key);
      const mark = kept?.headers.get(CONTENT_HEADER);
      if (!kept || mark === wanted.get(key)) return;
      if (mark) await data.delete(key);
      const load = loads.then(() => loadOriginal(data, key, mark ? null : kept));
      loads = Promise.allSettled([load]).then(() => undefined);
      await load;
    } finally {
      wanted.delete(key);
    }
  };

  const answer: typeof fetch = async (input, init) => {
    let request: Request;
    try {
      request = new Request(input, init);
    } catch {
      return original(input, init);
    }
    const kind = offlineKind({ method: request.method, url: request.url, offlineHeader: request.headers.get(OFFLINE_HEADER) }, origin);
    if (!kind || !(await on())) return original(input, init);
    const url = new URL(request.url);
    const key = url.pathname + url.search;
    const small = originalOfSmall(key);
    // A page asked for with the app's records (modules/offline/offline-kind.ts appRowsKeys).
    const rows = appRowsKeys(key);
    const stored = async () => {
      for (const lookupKey of rows ? rows.lookups : [small ?? key]) {
        const hit = await lookup(kind, lookupKey).catch(() => false as const);
        if (hit) return hit;
      }
      return undefined;
    };
    if (bridge.unreachable) {
      const hit = await stored();
      if (hit) return hit;
    }
    try {
      const response = await original(input, init);
      if (kind === "data" && response.headers.get(NO_COPY_HEADER) === "1") await drop(rows ? rows.lookups : [small ?? key]).catch(failed);
      else if (kind === "data" && !small && response.ok && response.status === 200) {
        const keptAs = rows ? rows.keep(response.headers.get("X-Flowplan-Rows")) : key;
        if (keptAs) keep(keptAs, response.clone()).catch(failed);
      }
      if (small) currentOriginal(small, response).catch(() => console.warn("Offline original not loaded"));
      return response;
    } catch (error) {
      // Only a failed network, not a cancelled request.
      if (!(error instanceof TypeError)) throw error;
      const hit = await stored();
      if (hit) return hit;
      throw error;
    }
  };

  const tried = new WeakSet<HTMLImageElement>();
  const image = async (img: HTMLImageElement) => {
    if (tried.has(img)) return false;
    const src = img.currentSrc || img.src;
    const kind = offlineKind({ method: "GET", url: src }, origin);
    if (!kind || !(await on())) return false;
    tried.add(img);
    const url = new URL(src, origin);
    const stored = await lookup(kind, originalOfSmall(url.pathname + url.search) ?? url.pathname + url.search).catch(() => false as const);
    if (!stored || !stored.ok) return false;
    img.removeAttribute("srcset");
    img.src = createUrl(await stored.blob());
    return true;
  };
  return { fetch: answer, image, reset: () => (enabled = null) };
}

let installed = false;
// Once per page, when the app offers its storage. Imported by
// modules/offline/ui/offline.ts, so it is in place before the workspace loads.
export function installAppOffline() {
  if (installed || globalThis.window === undefined) return;
  const bridge = appOfflineBridge();
  if (!bridge) return;
  installed = true;
  const shim = appOfflineFetch(bridge, window.fetch.bind(window), location.origin);
  window.fetch = shim.fetch;
  window.addEventListener(OFFLINE_CHANGED, shim.reset);
  document.addEventListener(
    "error",
    (event) => {
      if (event.target instanceof HTMLImageElement) shim.image(event.target).catch(() => console.warn("Offline image read failed"));
    },
    true,
  );
}
