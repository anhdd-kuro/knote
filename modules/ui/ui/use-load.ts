"use client";
// What a settings section (or any small view) shows from the server, with
// its states kept apart: `data` is null until the first answer, `error` is
// set when there is nothing to show because loading failed. Both go to
// <LoadState error={error} onRetry={reload}> (modules/ui/ui/load-state.tsx);
// "empty" is a successful answer without entries, never one of these.
//   - only the newest request counts, a late older answer is dropped;
//   - a refresh that fails keeps what is shown and goes to `onError`;
//   - `key` names what is loaded (a workspace): another one starts anew.
import { classifyError, describeError } from "@/modules/shared/error-kinds";
import { useT } from "@/modules/i18n/ui/i18n";
import { useLiveRef } from "./use-live-ref";
import { useAbortableTask } from "./use-abortable-task";
import { createContext, useCallback, useContext, useRef, useState } from "react";

// Counts the presses of "Aktualisieren" over an instance section
// (modules/settings/ui/settings.tsx AdminRefresh): what loads here loads again.
export const RefreshSignal = createContext(0);

type Held<T> = { key: string; data: T | null; error: unknown };
type Options = {
  key?: string;
  onError?: (message: string) => void;
  report?: (cause: Parameters<typeof classifyError>[0]) => void;
  // Another key shows what was there until its answer (a filter, a period).
  keep?: boolean;
  // "Aktualisieren" leaves this alone for now (unsaved changes).
  hold?: () => boolean;
};

export function useLoad<T>(load: () => Promise<T>, { key = "", onError, report, keep = false, hold }: Options = {}) {
  const t = useT();
  const [held, setHeld] = useState<Held<T>>({ key, data: null, error: null });
  const signal = useContext(RefreshSignal);
  const latest = useLiveRef({ load, key, onError, report, t, keep, hold, held });
  const asked = useRef(0);
  const reload = useCallback(async () => {
    const source = latest.current;
    if (!source) return;
    const request = ++asked.current;
    const shown = source.held.key === source.key && source.held.data !== null;
    if (!shown && !(source.keep && source.held.data !== null)) setHeld({ key: source.key, data: null, error: null });
    try {
      const data = await source.load();
      if (request === asked.current && latest.current?.key === source.key) setHeld({ key: source.key, data, error: null });
    } catch (error) {
      if (request !== asked.current || latest.current?.key !== source.key) return;
      if (latest.current.report) latest.current.report(error);
      else if (shown) {
        const message = error instanceof Error && !("status" in error) ? error.message : describeError({ kind: classifyError(error).kind }, latest.current.t).title;
        latest.current.onError?.(message);
      }
      if (!shown) setHeld({ key: source.key, data: null, error: error ?? new Error() });
    }
  }, [latest]);
  const set = useCallback((next: T | ((now: T) => T)) => {
    if (latest.current?.key !== key) return;
    asked.current++;
    setHeld((h) => {
      const data = next instanceof Function ? (h.data === null ? null : next(h.data)) : next;
      return data === null ? h : { key, data, error: null };
    });
  }, [key, latest]);
  const previous = useRef<{ key: string; signal: number } | null>(null);
  const fetchData = useCallback(async () => {
    const before = previous.current;
    previous.current = { key, signal };
    if (before?.key === key && before.signal !== signal && latest.current?.hold?.()) return;
    await reload();
  }, [key, signal, latest, reload]);
  useAbortableTask(fetchData, { onError: (error) => onError?.(error.message) });
  const own = held.key === key || (keep && held.data !== null);
  return { data: own ? held.data : null, error: own ? held.error : null, reload, set };
}
