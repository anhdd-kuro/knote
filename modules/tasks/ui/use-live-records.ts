"use client";
import { useCallback, useRef, useState } from "react";
import { liveReload } from "@/modules/ui/live-reload";
import { useSubscription } from "@/modules/ui/ui/effects";
import { reportError } from "@/modules/ui/ui/ui";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";

const LIVE_GAP_MS = 5000;

export function useLiveRecords(refresh: (signal: AbortSignal) => Promise<void>, held: boolean, day: string) {
  const [asked, setAsked] = useState(0);
  useSubscription(() => {
    const { signal, stop } = liveReload(() => setAsked((n) => n + 1), LIVE_GAP_MS, {
      now: () => Date.now(),
      hidden: () => document.visibilityState === "hidden",
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    window.addEventListener("flowplan:workspace-changed", signal);
    window.addEventListener("online", signal);
    document.addEventListener("visibilitychange", signal);
    return () => {
      window.removeEventListener("flowplan:workspace-changed", signal);
      window.removeEventListener("online", signal);
      document.removeEventListener("visibilitychange", signal);
      stop();
    };
  }, []);
  const loaded = useRef(`0 ${day}`);
  const follow = useCallback(async (signal: AbortSignal, reload: number) => {
    const wanted = `${reload} ${day}`;
    if (held || loaded.current === wanted) return;
    await refresh(signal);
    if (!signal.aborted) loaded.current = wanted;
  }, [held, day, refresh]);
  useAbortableTask(follow, { reload: asked, onError: reportError });
}
