"use client";
// The view of a database the person had open last (modules/document-model/page-view-prefs.ts):
// kept in the account like the folded records of a feed (feed-folds.ts), so
// the database opens there next time on every device. A failure (offline)
// keeps it for this tab.
import { useSubscription } from "@/modules/ui/ui/effects";
import { api } from "@/modules/ui/ui/ui";
import type { DatabaseData } from "@/modules/database-model/database-data";
import { appCache, pageKey } from "@/modules/shared/swr-cache";

// Views opened in this tab, ahead of page data cached from before.
const opened = new Map<string, string>();
// One request after the other, so the last view is the one kept.
let queue: Promise<unknown> = Promise.resolve();

// A view the server has not confirmed yet: a reload right after the change
// cuts the request off, so this tab keeps it and sends it again.
const PENDING = "flowplan.lastView.";
const pending = {
  get(databaseId: string) {
    try {
      return sessionStorage.getItem(PENDING + databaseId);
    } catch {
      return null;
    }
  },
  set(databaseId: string, viewId: string) {
    try {
      sessionStorage.setItem(PENDING + databaseId, viewId);
    } catch {}
  },
  done(databaseId: string, viewId: string) {
    try {
      if (sessionStorage.getItem(PENDING + databaseId) === viewId) sessionStorage.removeItem(PENDING + databaseId);
    } catch {}
  },
};
function send(databaseId: string, viewId: string) {
  queue = queue
    .then(() => api("/api/command", { action: "database.lastView", pageId: databaseId, viewId }))
    .then(() => pending.done(databaseId, viewId))
    .catch(() => {
      // Still pending: sent again when the database opens in this tab next.
      if (opened.get(databaseId) === viewId) opened.delete(databaseId);
    });
}

export const shownView = (databaseId: string, stored: string | null | undefined) => opened.get(databaseId) ?? pending.get(databaseId) ?? stored ?? null;

// The remembered view, else the database's standard view, else its first.
export const firstView = <V extends { id: string; default?: boolean }>(views: readonly V[], last: string | null): V =>
  views.find((v) => v.id === last) || views.find((v) => v.default) || views[0];

// The database opens in this view next time.
export function keepView(databaseId: string, viewId: string) {
  if (opened.get(databaseId) === viewId) return;
  opened.set(databaseId, viewId);
  const cache = appCache();
  const kept = cache.get<DatabaseData>(pageKey(databaseId));
  if (kept) cache.set(pageKey(databaseId), { ...kept.value, lastView: viewId }, { version: kept.version, policy: kept.persist ? "persist" : "memory" });
  pending.set(databaseId, viewId);
  send(databaseId, viewId);
}

// A view this tab could not send before a reload is sent again, once the
// database opened in it.
export function useSendPendingView(databaseId: string, viewId: string, on: boolean) {
  useSubscription(() => {
    if (!on || opened.has(databaseId) || pending.get(databaseId) !== viewId) return () => {};
    // After the commit, so a view left at once (or mounted twice) sends nothing.
    const timer = window.setTimeout(() => {
      if (opened.has(databaseId)) return;
      opened.set(databaseId, viewId);
      send(databaseId, viewId);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [databaseId, viewId, on]);
}
