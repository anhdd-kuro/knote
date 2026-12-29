"use client";
import { useSyncExternalStore } from "react";
import { fileThumbUrl } from "@/modules/files/file-thumb-url";
import { OFFLINE_MARKER, SETTINGS_CACHE, offlineStore } from "@/modules/ui/offline-store";

const READ_TIMEOUT = 500;
let tiles: "reading" | "small" | "original" | undefined;
const listeners = new Set<() => void>();
function decide(next: "small" | "original") {
  if (tiles !== "reading") return;
  tiles = next;
  for (const listener of listeners) listener();
}
async function keepsCopy() {
  const store = offlineStore();
  return !!store && !!(await (await store.open(SETTINGS_CACHE)).match(OFFLINE_MARKER));
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!tiles) {
    tiles = "reading";
    setTimeout(() => decide("original"), READ_TIMEOUT);
    keepsCopy().then(
      (kept) => decide(kept ? "original" : "small"),
      () => decide("original"),
    );
  }
  return () => {
    listeners.delete(listener);
  };
}

export function SmallPicture({ url, decoding }: { url: string; decoding?: "async" }) {
  const state = useSyncExternalStore(subscribe, () => tiles ?? "reading", () => "reading");
  const src = state === "small" || !url.startsWith("/api/files/") ? fileThumbUrl(url) : state === "original" ? url : undefined;
  return <img src={src} alt="" loading="lazy" decoding={decoding} />;
}
