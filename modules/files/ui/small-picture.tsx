"use client";
import { useState, useSyncExternalStore } from "react";
import { fileThumbUrl } from "@/modules/files/file-thumb-url";

const ANSWER_TIMEOUT = 500;
let worker: "asked" | "knows" | "silent" | undefined;
let question = 0;
const listeners = new Set<() => void>();
function set(next: typeof worker) {
  worker = next;
  for (const listener of listeners) listener();
}
function ask() {
  const controller = navigator.serviceWorker?.controller;
  const mine = ++question;
  if (!controller) {
    set("knows");
    return;
  }
  if (worker !== "silent") set("asked");
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    port1.close();
    if (mine === question) set("knows");
  });
  port1.start();
  controller.postMessage({ type: "flowplan-small-pictures" }, [port2]);
  setTimeout(() => {
    if (mine === question && worker === "asked") set("silent");
  }, ANSWER_TIMEOUT);
}
function start() {
  if (worker) return;
  worker = "asked";
  ask();
  navigator.serviceWorker?.addEventListener("controllerchange", ask);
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
  const known = state === "knows" || !url.startsWith("/api/files/") ? fileThumbUrl(url) : state === "silent" ? url : undefined;
  const [shown, setShown] = useState({ url, src: known });
  if (known && (shown.url !== url || shown.src !== known)) setShown({ url, src: known });
  return known ?? (shown.url === url ? shown.src : undefined);
}

export function SmallPicture({ url, decoding }: { url: string; decoding?: "async" }) {
  return <img src={useSmallPicture(url)} alt="" loading="lazy" decoding={decoding} />;
}
