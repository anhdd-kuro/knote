"use client";
// Where "Show on a display" (#1479) opens in the app: the choice of the
// display, then the remote over the app. Left without ending, the
// presentation goes on: a small bar keeps it alive and leads back.
import { useCallback, useRef, useState } from "react";
import dynamic from "@/modules/ui/ui/lazy-view";
import { createPortal } from "react-dom";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { isPresenting, keepPresentation, keptPresentation, SHOW_EVENT, ShowOnDisplayEvent, setPresentDisplays, type ShowRequest } from "@/modules/ui/ui/show-on-display";
import { useT } from "@/modules/i18n/ui/i18n";
import { loadView } from "@/modules/ui/ui/load-view";
import { markFocus, returnFocus } from "@/modules/ui/ui/dialog-focus";
import { topLayer } from "@/modules/ui/back-layers";
import { PresentBar } from "./present-bar";

const PresentDialog = dynamic(() => loadView(() => import("./present-dialog").then((m) => ({ default: m.PresentDialog }))), { ssr: false });
const PresentRemote = dynamic(() => loadView(() => import("./present-remote").then((m) => ({ default: m.PresentRemote }))), { ssr: false });

export function PresentHost({ available }: { available: boolean }) {
  const t = useT();
  const overlay = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<ShowRequest | null>(null),
    [running, setRunning] = useState<string | null>(keptPresentation),
    // Whether the remote covers the app, or only the bar is there.
    [open, setOpen] = useState(false);
  const run = useCallback((id: string | null, remote: boolean) => {
    keepPresentation(id);
    setRunning(id);
    setOpen(remote);
  }, []);
  useSubscription(() => {
    setPresentDisplays(available);
    return () => setPresentDisplays(false);
  }, [available]);
  useWindowListener(SHOW_EVENT, (event) => {
    if (event instanceof ShowOnDisplayEvent) setRequest(event.request);
  });
  // The remote covers the app: what lies under it takes no focus meanwhile,
  // and gets it back at the end.
  useLayoutSync(() => {
    if (!open) return;
    const app = document.querySelector<HTMLElement>(".app-shell");
    const el = overlay.current,
      before = markFocus(el);
    if (app) app.inert = true;
    el?.focus({ preventScroll: true });
    return () => {
      if (app) app.inert = false;
      returnFocus(before, el);
      // Opened from the bar: that is a new one now, with a new button.
      if (document.activeElement === document.body) document.querySelector<HTMLElement>(".present-bar button")?.focus({ preventScroll: true });
    };
  }, [open]);
  // One that has ended meanwhile (the remote says so) leaves no bar.
  const leave = useCallback(() => (isPresenting() ? setOpen(false) : run(null, false)), [run]);
  // Escape leaves the remote, and with it "back" (modules/ui/back-layers.ts); a
  // dialog above it closes first, one below it (a record the presentation
  // was started from) stays.
  useSubscription(() => {
    if (!open) return () => {};
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || topLayer() !== overlay.current) return;
      e.preventDefault();
      e.stopPropagation();
      leave();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open, leave]);
  const close = useCallback(() => setRequest(null), []);
  return (
    <>
      {request && (
        <PresentDialog
          request={request}
          onClose={close}
          onStart={(id) => {
            setRequest(null);
            run(id, true);
          }}
        />
      )}
      {running && !open && <PresentBar key={running} id={running} onOpen={() => setOpen(true)} onEnded={() => run(null, false)} />}
      {running &&
        open &&
        createPortal(
          <div ref={overlay} className="present-remote-overlay" role="dialog" aria-modal="true" aria-label={t("Fernbedienung der Präsentation", "Presentation remote")} tabIndex={-1}>
            <PresentRemote id={running} onClose={() => run(null, false)} onLeave={leave} />
          </div>,
          document.body,
        )}
    </>
  );
}
