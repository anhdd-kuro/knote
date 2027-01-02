"use client";
// The state of a record's overlay (modules/databases/ui/related-record.tsx), apart from
// its dialog: modules/screens/ui/record-over-host.tsx is on every page and loads the
// dialog with the first record.
import { useCallback, useRef, useState } from "react";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { useSubscription } from "@/modules/ui/ui/effects";
import { leaveTo } from "@/modules/settings-kit/history-nav";
import { pageLocationHash } from "@/modules/ui/page-location";
import { onRelatedEntry, pushRelatedEntry } from "@/modules/ui/related-record";

export type RelatedTarget = { pageId: string; rowId: string };
type Open = RelatedTarget & { token: string };

// The overlay's state for one view: open(), close() (Back, the dialog's
// close button, Escape, dragging the sheet down) and openInDatabase().
export function useRelatedRecord() {
  const [target, setTarget] = useState<Open | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const currentRef = useLiveRef(target);
  useSubscription(() => {
    // Back (or forward) away from the overlay's entry closes it; a link
    // inside the record (backlinks, mentions) leads elsewhere and closes it.
    const pop = () => {
      if (target && !onRelatedEntry(history, target.token)) setTarget(null);
    };
    const leave = () => setTarget(null);
    const events = target ? window : null;
    events?.addEventListener("popstate", pop);
    events?.addEventListener("hashchange", leave);
    return () => {
      events?.removeEventListener("popstate", pop);
      events?.removeEventListener("hashchange", leave);
    };
  }, [target]);
  const open = useCallback((next: RelatedTarget, from?: HTMLElement | null) => {
    opener.current = from || null;
    const token = Math.random().toString(36).slice(2);
    // Another record from inside the overlay takes its entry.
    const previous = currentRef.current;
    pushRelatedEntry(history, token, !!previous && onRelatedEntry(history, previous.token));
    setTarget({ ...next, token });
  }, [currentRef]);
  const close = useCallback(() => {
    const open = currentRef.current;
    if (!open) return;
    setTarget(null);
    if (onRelatedEntry(history, open.token)) history.back();
    const back = opener.current;
    requestAnimationFrame(() => {
      if (back?.isConnected) back.focus();
    });
  }, [currentRef]);
  // full: as a page of its own ("Als Seite öffnen", #231).
  const openInDatabase = useCallback((full?: boolean) => {
    const open = currentRef.current;
    if (!open) return;
    setTarget(null);
    // In place of the overlay's entry: Back from the database returns to
    // the view the record was opened from.
    leaveTo(pageLocationHash({ pageId: open.pageId, rowId: open.rowId, full: full === true }), onRelatedEntry(history, open.token) ? "replace" : "push");
  }, [currentRef]);
  return { target, open, close, openInDatabase };
}
