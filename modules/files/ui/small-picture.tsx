"use client";
import { useSyncExternalStore } from "react";
import { fileThumbUrl } from "@/modules/files/file-thumb-url";

const ANSWER_TIMEOUT = 500;
let worker: "asked" | "knows" | "silent" | undefined;
const listeners = new Set<() => void>();
function set(next: typeof worker) {
  worker = next;
  for (const listener of listeners) listener();
}
function ask() {
  const controller = navigator.serviceWorker?.controller;
  if (!controller) {
    set("knows");
    return;
  }
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    port1.close();
    set("knows");
  });
  port1.start();
  controller.postMessage({ type: "flowplan-small-pictures" }, [port2]);
}
function start() {
  if (worker) return;
  worker = "asked";
  ask();
  navigator.serviceWorker?.addEventListener("controllerchange", ask);
  setTimeout(() => {
    if (worker === "asked") set("silent");
  }, ANSWER_TIMEOUT);
}
function subscribe(listener: () => void) {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const current = () => worker ?? (navigator.serviceWorker?.controller ? "asked" : "knows");

export function useSmallPicture(url: string) {
  const state = useSyncExternalStore(subscribe, current, () => "knows");
  if (state === "knows" || !url.startsWith("/api/files/")) return fileThumbUrl(url);
  return state === "silent" ? url : undefined;
}

export function SmallPicture({ url, decoding }: { url: string; decoding?: "async" }) {
  return <img src={useSmallPicture(url)} alt="" loading="lazy" decoding={decoding} />;
}
