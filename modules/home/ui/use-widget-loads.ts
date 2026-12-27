"use client";
import { useCallback, useRef, useState } from "react";
import { useContentChanges } from "@/modules/ui/ui/content-changes";
import { useInterval } from "@/modules/ui/ui/browser-effects";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { untilAnswered } from "@/modules/ui/until-answered";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useAccessLosses, type AccessData } from "@/modules/ui/ui/use-access-losses";

const REFRESH_GAP_MS = 20_000;

type WidgetLoads<T> = {
  boot: AccessData;
  load: (signal: AbortSignal) => Promise<T>;
  delay: number;
  onSuccess: (result: T) => void;
  onError: (error: Error) => void;
};

export function useWidgetLoads<T>({ boot, load, delay, onSuccess, onError }: WidgetLoads<T>) {
  const [version, setVersion] = useState(0),
    [signals, setSignals] = useState(0);
  const losses = useAccessLosses(boot);
  const lastLoad = useRef(0);
  const running = useRef<AbortSignal | null>(null);
  const begin = useCallback(
    async (signal: AbortSignal) => {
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
  const refreshIfStale = useCallback(() => {
    if (Date.now() - lastLoad.current >= REFRESH_GAP_MS && document.visibilityState === "visible") follow();
  }, [follow]);
  const lastFollowed = useRef(0);
  const planned = useRef<{ at: number; timer: number } | undefined>(undefined);
  const refreshAt = useCallback(
    (at: number) => {
      if (planned.current && planned.current.at <= at) return;
      window.clearTimeout(planned.current?.timer);
      const run = () => {
        planned.current = undefined;
        lastFollowed.current = Date.now();
        follow();
      };
      planned.current = { at, timer: window.setTimeout(run, Math.max(0, at - Date.now())) };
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
  const seen = useRef({ boot, losses });
  useLayoutSync(() => {
    const before = seen.current;
    seen.current = { boot, losses };
    if (before.losses !== losses && running.current) reload();
    else if (before.boot !== boot) refreshAt(lastLoad.current + REFRESH_GAP_MS);
  }, [boot, losses, reload, refreshAt]);
  useInterval(() => {
    if (document.visibilityState === "visible") follow();
  }, 5 * 60_000);
  return reload;
}
