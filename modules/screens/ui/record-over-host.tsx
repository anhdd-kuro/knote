"use client";
// Shows the records opened with openRecordOver() (modules/ui/ui/record-over.ts,
// #2075) in their database's own dialog over the current screen
// (modules/databases/ui/related-record.tsx): closing it or Back returns there.
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import dynamic from "@/modules/ui/ui/lazy-view";
import { PHONE_MEDIA } from "@/modules/ui/phone-media";
import { parsePageLocation } from "@/modules/ui/page-location";
import { recordsOpenOver } from "@/modules/database-model/page-open-pref";
import { usePageOpen } from "@/modules/database-model/page-open-pref-client";
import { appCache, pageKey } from "@/modules/shared/swr-cache";
import { RECORD_OVER } from "@/modules/ui/ui/record-over";
import type { RecordData, DatabaseViewProps } from "@/modules/databases/ui/related-record";
import { loadView } from "@/modules/ui/ui/load-view";
import { useRelatedRecord, type RelatedTarget } from "@/modules/databases/ui/use-related-record";
import type { AiStatus } from "@/modules/shared/features";
import type { Page, MemberProfile } from "@/modules/shared/types";

const RelatedRecord = dynamic(() => loadView(() => import("@/modules/databases/ui/related-record").then((m) => m.RelatedRecord)), { ssr: false });

export function RecordOverHost(props: {
  onChanged: DatabaseViewProps["onRefresh"];
  onError: (message: string) => void;
  userId: string;
  members: MemberProfile[];
  pages: Page[];
  ai?: AiStatus;
  favoriteRows?: { pageId: string; rowId: string; title: string }[];
}) {
  const { target, open, close, openInDatabase } = useRelatedRecord();
  const pref = usePageOpen();
  const over = (data: RecordData) => !data.locked && !!data.database && recordsOpenOver(pref, data.database);
  useWindowListener(RECORD_OVER, (event) => {
    const next = event.detail;
    if (event.defaultPrevented || window.matchMedia(PHONE_MEDIA).matches) return;
    if (parsePageLocation(location.hash)?.pageId === next.pageId) return;
    // A kept copy says at once how the database opens its records; without
    // one the answer does (`stay` below).
    const kept = appCache().get<RecordData>(pageKey(next.pageId))?.value;
    if (kept && !over(kept)) return;
    event.preventDefault();
    open(next, document.activeElement instanceof HTMLElement ? document.activeElement : null);
  });
  if (!target) return null;
  return <RelatedRecord {...props} key={target.rowId} target={target} onClose={close} onOpenInDatabase={openInDatabase} stay={over} />;
}

declare global {
  interface WindowEventMap {
    [RECORD_OVER]: CustomEvent<RelatedTarget>;
  }
}
