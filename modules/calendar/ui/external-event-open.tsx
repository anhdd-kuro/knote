"use client";
// Opens an event of an iCal calendar (#1924, modules/calendar/ui/external-event.tsx)
// from the calendars that show it; the dialog loads when it is first needed.
import { useCallback, useState } from "react";
import dynamic from "@/modules/ui/ui/lazy-view";
import { loadView } from "@/modules/ui/ui/load-view";
import type { ExternalEventItem } from "./external-event";

export type { ExternalEventItem } from "./external-event";

const ExternalEvent = dynamic(() => loadView(() => import("./external-event")), { ssr: false });
export function useExternalEvent(workspaceId: string) {
  const [item, setItem] = useState<ExternalEventItem | null>(null);
  const [used, setUsed] = useState(false);
  const open = useCallback((next: ExternalEventItem) => {
    setUsed(true);
    setItem(next);
  }, []);
  return { open, dialog: used ? <ExternalEvent workspaceId={workspaceId} item={item} onClose={() => setItem(null)} /> : null };
}
