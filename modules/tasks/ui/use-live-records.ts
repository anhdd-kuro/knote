"use client";
import { useRef } from "react";
import { liveRecords, type LiveRecordsEnv } from "@/modules/tasks/live-records";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { MY_TASKS_CHANGED_EVENT, spread } from "@/modules/ui/ui/use-workspace-signals";

const LIVE_GAP_MS = 5000;

export type LiveSource = Pick<LiveRecordsEnv<number>, "ask" | "other" | "lost">;

export function useLiveRecords(source: LiveSource, held: boolean, day: string) {
  const nowRef = useLiveRef({ held, day });
  const reload = useRef<ReturnType<typeof liveRecords> | null>(null);
  useSubscription(() => {
    const live = liveRecords({
      ...source,
      away: () => document.visibilityState === "hidden" || navigator.onLine === false,
      gap: LIVE_GAP_MS,
      spread: () => spread({ boot: true, page: false }),
      now: () => performance.now(),
      setTimeout: (fn, ms) => window.setTimeout(fn, ms),
      clearTimeout: (id) => window.clearTimeout(id),
    });
    reload.current = live;
    if (nowRef.current) live.follow(nowRef.current.held, nowRef.current.day);
    window.addEventListener("flowplan:workspace-changed", live.changed);
    window.addEventListener(MY_TASKS_CHANGED_EVENT, live.changed);
    window.addEventListener("online", live.back);
    document.addEventListener("visibilitychange", live.back);
    return () => {
      window.removeEventListener("flowplan:workspace-changed", live.changed);
      window.removeEventListener(MY_TASKS_CHANGED_EVENT, live.changed);
      window.removeEventListener("online", live.back);
      document.removeEventListener("visibilitychange", live.back);
      live.stop();
      reload.current = null;
    };
  }, [source, nowRef]);
  useLayoutSync(() => {
    reload.current?.follow(held, day);
  }, [held, day]);
}
