"use client";
import { useCallback, useRef } from "react";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { useSubscription } from "@/modules/ui/ui/effects";
import { reportError } from "@/modules/ui/ui/ui";
import { syncEnd, type CalendarSyncMapping, type CalendarSyncStatus } from "../calendar-sync-view";

// Upstream's home of what the calendar sync shows outside the settings (the
// database's "Kalendersynchronisation" dialog, the connect wizard). The fork
// keeps these where they were before: the provider's name in
// modules/calendar/calendar-sync-view.ts, MappingStatus and syncedAt in
// ./calendar-mapping-status.tsx (with their Tailwind utilities). Kept apart
// from ./calendar-connections.tsx so a database page does not load the
// whole settings list.
export type { CalendarSyncStatus } from "@/modules/calendar/calendar-sync-view";
export { providerName } from "@/modules/calendar/calendar-sync-view";
export { MappingStatus, syncedAt, SyncProgress } from "./calendar-mapping-status";

const POLL_MS = 2000;
// Nothing seen of the sync for this long: it was cut off.
const PATIENCE_MS = 5 * 60_000;
export type SyncBefore = Pick<CalendarSyncMapping, "lastSyncAt" | "failures">;
// Syncs run on the server without the page: `follow` asks for the status
// (soon at first, then every two seconds) until the sync ended and says how
// (null: closed meanwhile, or nothing was heard of it); `seen` is called once
// the page had its first look. One found running, started elsewhere, is
// followed by itself. `load` puts the status on the page and returns it, null
// when it could not be read.
export function useSyncFollow(status: CalendarSyncStatus | null, load: () => Promise<CalendarSyncStatus | null>) {
  const followed = useRef(new Set<string>());
  const latest = useLiveRef(load);
  const follow = useCallback(async (id: string, before: SyncBefore, seen?: () => void) => {
    followed.current.add(id);
    try {
      let heard = Date.now();
      for (let wait = 250; latest.current && Date.now() - heard < PATIENCE_MS; wait = Math.min(POLL_MS, wait * 2)) {
        const now = await latest.current();
        seen?.();
        seen = undefined;
        const mapping = now?.mappings.find((m) => m.id === id);
        const end = now && syncEnd(before, mapping);
        if (end) return { end, error: mapping?.lastError ?? null };
        if (mapping?.syncing) heard = Date.now();
        await new Promise((resolve) => setTimeout(resolve, wait));
      }
      return null;
    } finally {
      followed.current.delete(id);
    }
  }, [latest]);
  useSubscription(() => {
    const timer = window.setTimeout(() => {
      for (const m of status?.mappings ?? []) {
        if (m.syncing && !followed.current.has(m.id)) follow(m.id, m).catch(reportError);
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [status, follow]);
  return follow;
}
