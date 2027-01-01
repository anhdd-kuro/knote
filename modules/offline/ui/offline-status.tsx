"use client";
import { useEventListener } from "@/modules/ui/ui/browser-effects";
import { useSubscription } from "@/modules/ui/ui/effects";
// Offline as a small icon at the end of the top bar (#296) instead of a
// full-width banner: tapping it opens the explanation. Screen readers still
// hear the change once (the status text below, with whether the last change
// reached the server, #1990), without the banner taking
// the page's room while offline. A drop of a moment (a tunnel) shows
// nothing: the icon waits a few seconds (modules/offline/calm-offline.ts, #1354).
import { useRef, useState, useSyncExternalStore } from "react";
import { WifiSlash } from "@phosphor-icons/react";
import { calmOffline } from "@/modules/offline/calm-offline";
import { offlineMessage } from "@/modules/i18n/save-status";
import { useT } from "@/modules/i18n/ui/i18n";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import type { SaveStatusStore } from "@/modules/documents/ui/save-status-badge";
import { useBackLayer } from "@/modules/ui/ui/use-back-layer";

// `onBack`: online again after the icon showed (modules/app-shell/back-online.ts).
// `saving`: the save state of the open document, where there is one;
// `waiting`: pages with changes only on this device (modules/unsent/unsent.ts).
export function OfflineStatus({ online, onBack, saving, waiting }: { online: boolean; onBack?: () => void; saving: SaveStatusStore | null; waiting: number }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  const calm = useRef<ReturnType<typeof calmOffline> | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  const back = useLiveRef(onBack);
  // One calm for the component's life (its start counts for the grace);
  // every change of the connection goes to it. Stopping between two changes
  // drops nothing: after a change back online no timer is pending.
  useSubscription(() => {
    const c = (calm.current ??= calmOffline((value) => {
      setShown(value);
      if (value) return;
      setOpen(false);
      back.current?.();
    }));
    c.update(online);
    return () => c.stop();
  }, [online, back]);
  const explanation = t(
    "Offline – du siehst den zuletzt gespeicherten Stand. Textänderungen werden später abgeglichen.",
    "Offline – you see the last saved state. Text changes are synced later.",
  );
  const target = open ? globalThis.document : null;
  useEventListener(target, "pointerdown", (event) => {
    if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false);
  });
  useEventListener(target, "keydown", (event) => {
    if (event.key === "Escape") setOpen(false);
  });
  useBackLayer(open, () => setOpen(false));
  // The live region stays in place (an empty one while online), so the
  // message arriving in it is announced once; going back online only
  // empties it, without an announcement.
  return (
    <>
      <span className="sr-only" role="status">
        {shown && <OfflineMessage saving={saving} waiting={waiting} />}
      </span>
      {shown && (
        <span className="offline-tints phone:relative ml-auto inline-flex flex-none items-center" ref={box}>
          <button
            type="button"
            className="icon-button offline-status-button text-offline-icon [background:var(--offline-bg)] hover-any:[background:var(--offline-bg-hover)] aria-expanded:[background:var(--offline-bg-hover)]"
            aria-label={t("Offline – Details", "Offline – details")}
            title={t("Offline", "Offline")}
            aria-expanded={open}
            aria-controls="offline-status-note"
            onClick={() => setOpen((value) => !value)}
          >
            <WifiSlash size={18} weight="bold" />
          </button>
          {/* Phones: the bar's other buttons are right of the icon, so the note
              takes the bar's width instead of hanging off the screen. */}
          {open && (
            <span
              className="offline-status-note absolute top-[calc(100%+0.375rem)] right-0 max-phone:right-3 max-phone:left-3 z-60 w-max max-phone:w-auto max-w-[min(20rem,calc(100vw-1.5rem))] max-phone:max-w-none rounded-[0.5rem] border border-offline-border bg-offline-bg px-3 py-2 text-md leading-[1.4] text-offline-text shadow-offline-note"
              id="offline-status-note"
              role="note"
            >
              {explanation}
            </span>
          )}
        </span>
      )}
    </>
  );
}

const none = () => () => undefined;
const nothing = () => null;
// On its own: it follows the save state only while offline.
function OfflineMessage({ saving, waiting }: { saving: SaveStatusStore | null; waiting: number }) {
  const t = useT();
  const status = useSyncExternalStore(saving?.subscribe ?? none, saving?.get ?? nothing, saving?.get ?? nothing);
  return <>{offlineMessage(status, waiting, t)}</>;
}
