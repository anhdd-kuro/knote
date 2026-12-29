"use client";

import { useSyncExternalStore } from "react";
import { fileThumbUrl } from "@/modules/files/file-thumb-url";
import { OFFLINE_MARKER, SETTINGS_CACHE, offlineStore } from "@/modules/ui/offline-store";

const TICK = 50;
const TICKS = { first: 10, taken: 100 };
type Tiles = "waiting" | "small" | "original";
let tiles: Tiles | undefined;
const listeners = new Set<() => void>();

async function keepsCopy() {
  const store = offlineStore();
  return !!store && !!(await (await store.open(SETTINGS_CACHE)).match(OFFLINE_MARKER));
}
const controller = () => navigator.serviceWorker?.controller ?? null;
function knowsSmallPictures(worker: ServiceWorker) {
  return new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve(true);
    };
    worker.postMessage({ type: "flowplan-small-pictures" }, [port2]);
  });
}
async function patience(ticks: number) {
  for (let tick = 0; tick < ticks; tick++) await new Promise((resolve) => setTimeout(resolve, TICK));
  return false;
}
async function choose() {
  if (tiles === "original") return;
  const worker = controller();
  const small = await Promise.race([
    keepsCopy().then((copy) => !copy && (!worker || knowsSmallPictures(worker)), () => false),
    patience(tiles === "small" ? TICKS.taken : TICKS.first),
  ]);
  if (worker !== controller()) return;
  tiles = small ? "small" : "original";
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!tiles) {
    tiles = "waiting";
    navigator.serviceWorker?.addEventListener("controllerchange", choose);
    choose().catch(() => console.warn("Small pictures are not available"));
  }
  return () => {
    listeners.delete(listener);
  };
}

export function SmallPicture({ url, decoding }: { url: string; decoding?: "async" }) {
  const state = useSyncExternalStore<Tiles>(subscribe, () => tiles ?? "waiting", () => "waiting");
  const src = state === "small" || !url.startsWith("/api/files/") ? fileThumbUrl(url) : state === "original" ? url : undefined;
  return <img src={src} alt="" loading="lazy" decoding={decoding} />;
}
