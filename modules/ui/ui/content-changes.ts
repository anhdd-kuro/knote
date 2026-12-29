"use client";
import { useEffectEvent } from "react";
import { liveReload } from "@/modules/ui/live-reload";
import { useSubscription } from "./effects";

export const CONTENT_CHANGED_EVENT = "flowplan:content-changed";
const GAP_MS = 10_000,
  SPREAD_MS = 1000;
export function useContentChanges(changed: () => void) {
  const run = useEffectEvent(changed);
  useSubscription(() => {
    const reload = liveReload(() => run(), GAP_MS, {
      now: () => Date.now(),
      hidden: () => document.visibilityState === "hidden",
      setTimeout: (fn, ms) => window.setTimeout(fn, ms + Math.random() * SPREAD_MS),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    window.addEventListener(CONTENT_CHANGED_EVENT, reload.signal);
    document.addEventListener("visibilitychange", reload.shown);
    return () => {
      window.removeEventListener(CONTENT_CHANGED_EVENT, reload.signal);
      document.removeEventListener("visibilitychange", reload.shown);
      reload.stop();
    };
  }, []);
}
