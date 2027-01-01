"use client";
// Where "Show on a display" (#1479) opens in the app: the choice of the
// display, then the remote over the app until the presentation ends.
import { useCallback, useRef, useState } from "react";
import dynamic from "@/modules/ui/ui/lazy-view";
import { createPortal } from "react-dom";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { SHOW_EVENT, ShowOnDisplayEvent, setPresentDisplays, type ShowRequest } from "@/modules/ui/ui/show-on-display";
import { useT } from "@/modules/i18n/ui/i18n";
import { loadView } from "@/modules/ui/ui/load-view";
import { markFocus, returnFocus } from "@/modules/ui/ui/dialog-focus";

const PresentDialog = dynamic(() => loadView(() => import("./present-dialog").then((m) => ({ default: m.PresentDialog }))), { ssr: false });
const PresentRemote = dynamic(() => loadView(() => import("./present-remote").then((m) => ({ default: m.PresentRemote }))), { ssr: false });

export function PresentHost({ available }: { available: boolean }) {
  const t = useT();
  const overlay = useRef<HTMLDivElement>(null);
  const [request, setRequest] = useState<ShowRequest | null>(null),
    [running, setRunning] = useState<string | null>(null);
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
    if (!running) return;
    const app = document.querySelector<HTMLElement>(".app-shell");
    const el = overlay.current,
      before = markFocus(el);
    if (app) app.inert = true;
    el?.focus({ preventScroll: true });
    return () => {
      if (app) app.inert = false;
      returnFocus(before, el);
    };
  }, [running]);
  const close = useCallback(() => setRequest(null), []);
  return (
    <>
      {request && (
        <PresentDialog
          request={request}
          onClose={close}
          onStart={(id) => {
            setRequest(null);
            setRunning(id);
          }}
        />
      )}
      {running &&
        createPortal(
          <div ref={overlay} className="present-remote-overlay" role="dialog" aria-modal="true" aria-label={t("Fernbedienung der Präsentation", "Presentation remote")} tabIndex={-1}>
            <PresentRemote id={running} onClose={() => setRunning(null)} />
          </div>,
          document.body,
        )}
    </>
  );
}
