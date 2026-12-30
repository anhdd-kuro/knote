"use client";

import { useState, useSyncExternalStore } from "react";
import { fileThumbUrl } from "@/modules/files/file-thumb-url";
import { OFFLINE_MARKER, SETTINGS_CACHE, offlineStore } from "@/modules/ui/offline-store";

const TICK = 50;
const TICKS = 10;
type Tiles = "waiting" | "small" | "original";
let tiles: Tiles | undefined;
const listeners = new Set<() => void>();
function show(next: Tiles) {
  tiles = next;
  for (const listener of listeners) listener();
}

function workers() {
  try {
    return navigator.serviceWorker ?? null;
  } catch {
    return null;
  }
}
const controller = () => workers()?.controller ?? null;
async function keepsCopy() {
  const store = offlineStore();
  return !!store && !!(await (await store.open(SETTINGS_CACHE)).match(OFFLINE_MARKER));
}
function knowsSmallPictures(worker: ServiceWorker) {
  return new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ type: "flowplan-small-pictures" }, [port2]);
    port1.onmessage = () => {
      port1.close();
      resolve(true);
    };
  });
}
async function smallFits(worker: ServiceWorker | null) {
  try {
    return !(await keepsCopy()) && (!worker || (await knowsSmallPictures(worker)));
  } catch {
    return false;
  }
}
async function patience() {
  for (let tick = 0; tick < TICKS; tick++) await new Promise((resolve) => setTimeout(resolve, TICK));
  return false;
}
async function choose() {
  if (tiles === "original") return;
  show("waiting");
  const worker = controller();
  const small = await Promise.race([smallFits(worker), patience()]);
  if (tiles === "waiting" && worker === controller()) show(small ? "small" : "original");
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!tiles) {
    workers()?.addEventListener("controllerchange", choose);
    choose().catch(() => show("original"));
  }
  return () => {
    listeners.delete(listener);
  };
}

const UNSEEN = { position: "absolute", width: 1, height: 1, opacity: 0, pointerEvents: "none" } as const;
export function SmallPicture({ url, decoding }: { url: string; decoding?: "async" }) {
  const state = useSyncExternalStore<Tiles>(subscribe, () => tiles ?? "waiting", () => "waiting");
  const [loaded, setLoaded] = useState<string>();
  const small = fileThumbUrl(url);
  const own = url.startsWith("/api/files/");
  const swaps = own && state === "original" && loaded === small && small !== url;
  const fits = !own || state === "small" || loaded === small;
  const src = fits ? small : state === "original" ? url : undefined;
  return (
    <>
      {swaps && <img src={url} alt="" aria-hidden loading="lazy" style={UNSEEN} onLoad={() => setLoaded(url)} />}
      <img src={src} alt="" loading="lazy" decoding={decoding} onLoad={() => setLoaded(src)} />
    </>
  );
}
