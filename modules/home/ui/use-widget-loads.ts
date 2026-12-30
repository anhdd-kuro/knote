"use client";
import { useCallback, useRef, useState } from "react";
import { useContentChanges } from "@/modules/ui/ui/content-changes";
import { useInterval } from "@/modules/ui/ui/browser-effects";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { untilAnswered } from "@/modules/ui/until-answered";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { CALENDAR_CHANGED_EVENT } from "@/modules/calendar/ui/calendar-wizard-event";

const REFRESH_GAP_MS = 20_000;

type WidgetLoads<T> = {
  boot: object;
  load: (signal: AbortSignal) => Promise<T>;
  delay: number;
  onSuccess: (result: T) => void;
  onError: (error: Error) => void;
};

export function useWidgetLoads<T>({ boot, load, delay, onSuccess, onError }: WidgetLoads<T>) {
  const [version, setVersion] = useState(0),
    [signals, setSignals] = useState(0);
  const lastLoad = useRef(0);
  const lastFollowed = useRef(0);
  const running = useRef<AbortSignal | null>(null);
  const planned = useRef<{ at: number; timer: number } | undefined>(undefined);
  const begin = useCallback(
    async (signal: AbortSignal) => {
      window.clearTimeout(planned.current?.timer);
      planned.current = undefined;
      lastLoad.current = Date.now();
      running.current = signal;
      try {
        return await untilAnswered(load, signal);
      } finally {
        if (running.current === signal) running.current = null;
      }
    },
    [load],
  );
  useAbortableTask(begin, { delay, reload: version, follow: signals, onSuccess, onError });
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const follow = useCallback(() => setSignals((n) => n + 1), []);
  // A calendar connected or changed, a task ticked off in the agenda (#1924).
  useSubscription(() => {
    window.addEventListener(CALENDAR_CHANGED_EVENT, reload);
    return () => window.removeEventListener(CALENDAR_CHANGED_EVENT, reload);
  }, [reload]);
  const refreshIfStale = useCallback(() => {
    if (Date.now() - lastLoad.current >= REFRESH_GAP_MS && document.visibilityState === "visible") follow();
  }, [follow]);
  const refreshAt = useCallback(
    (at: number) => {
      if (planned.current && planned.current.at <= at) return;
      window.clearTimeout(planned.current?.timer);
      function plan(next: number) {
        planned.current = { at: next, timer: window.setTimeout(run, Math.max(0, next - Date.now())) };
      }
      function run() {
        if (running.current) return plan(Date.now() + REFRESH_GAP_MS);
        planned.current = undefined;
        lastFollowed.current = Date.now();
        follow();
      }
      plan(at);
    },
    [follow],
  );
  useContentChanges(() => refreshAt(lastFollowed.current + REFRESH_GAP_MS));
  useSubscription(() => {
    document.addEventListener("visibilitychange", refreshIfStale);
    return () => {
      document.removeEventListener("visibilitychange", refreshIfStale);
      window.clearTimeout(planned.current?.timer);
      planned.current = undefined;
    };
  }, [refreshIfStale]);
  const seenBoot = useRef(boot);
  useLayoutSync(() => {
    if (seenBoot.current === boot) return;
    seenBoot.current = boot;
    if (Date.now() - lastLoad.current > REFRESH_GAP_MS) {
      lastLoad.current = Date.now();
      reload();
    } else refreshAt(lastLoad.current + REFRESH_GAP_MS);
  }, [boot, reload, refreshAt]);
  useInterval(() => {
    if (document.visibilityState === "visible") reload();
  }, 5 * 60_000);
  return reload;
}
