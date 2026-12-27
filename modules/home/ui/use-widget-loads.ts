"use client";
import { useCallback, useRef, useState } from "react";
import { useContentChanges } from "@/modules/ui/ui/content-changes";
import { useInterval } from "@/modules/ui/ui/browser-effects";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { untilAnswered } from "@/modules/ui/until-answered";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";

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
  const begin = useCallback(
    async (signal: AbortSignal) => {
      lastLoad.current = Date.now();
      return await untilAnswered(load, signal);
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
  const seenBoot = useRef(boot);
  useLayoutSync(() => {
    if (seenBoot.current !== boot) refreshAt(lastLoad.current + REFRESH_GAP_MS);
    seenBoot.current = boot;
  }, [boot, refreshAt]);
  useInterval(() => {
    if (document.visibilityState === "visible") follow();
  }, 5 * 60_000);
  return reload;
}
