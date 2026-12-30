"use client";
import { useState } from "react";
import dynamic from "@/modules/ui/ui/lazy-view";
import { loadView } from "@/modules/ui/ui/load-view";
import type { ExternalEventItem } from "./external-event";

export type { ExternalEventItem } from "./external-event";

const ExternalEvent = dynamic(() => loadView(() => import("./external-event")), { ssr: false });
export function useExternalEvent(workspaceId: string) {
  const [item, setItem] = useState<ExternalEventItem | null>(null);
  const [used, setUsed] = useState(false);
  function open(next: ExternalEventItem) {
    setUsed(true);
    setItem(next);
  }
  return { open, dialog: used ? <ExternalEvent workspaceId={workspaceId} item={item} onClose={() => setItem(null)} /> : null };
}
