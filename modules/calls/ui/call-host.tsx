"use client";
// Where the call of this tab lives (#952), mounted once by the workspace
// (modules/app-shell/ui/workspace-app.tsx): the call screen – docked beside the page
// or, when the column is needed for something else or the person goes on to
// other pages, a small bar – loaded with the first call; and an incoming
// ring (the live signal's "ring", modules/workspaces/workspace-live.ts) with "Ablehnen" and
// "Annehmen" – gone on every tab and device once the person joined the call
// on one of them (the live signal's "ring-stop") – ringing with the
// person's notification sound (the bell when
// it is off) – silent when they do not want to be disturbed now (`quiet`,
// modules/chat/chat-presence.ts). A conversation's call (#951) opens the
// conversation beside it. Two shortcuts answer a ring from anywhere, also
// while writing (#2099, modules/calls/ring-keys.ts); the buttons name them where
// a keyboard is.
import { cn } from "@/modules/ui/cn";
import dynamic from "@/modules/ui/ui/lazy-view";
import { useRef, useState, useSyncExternalStore, useCallback } from "react";
import { z } from "zod";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { useSubscription } from "@/modules/ui/ui/effects";
import { PhoneCall } from "@phosphor-icons/react";
import { moduleShownIn } from "@/modules/instance/feature-modules";
import { useHiddenModules } from "@/modules/feature-modules/feature-modules-client";
import { showError } from "@/modules/ui/ui/ui";
import { answerRing, holdRing } from "@/modules/calls/ring-keys";
import { markFocus, returnFocus } from "@/modules/ui/ui/dialog-focus";
import { useT } from "@/modules/i18n/ui/i18n";
import { loadView } from "@/modules/ui/ui/load-view";
import { activeCall, joinCall, serverActiveCall, subscribeActiveCall } from "./call-store";
import { announce } from "@/modules/ui/announce";
import { useKeyboardHints } from "@/modules/ui/keyboard-hints";
import { matchAction } from "@/modules/ui/keymap";
import { desktopApp } from "@/modules/ui/native-app";
import { notificationSound, playNotificationSound } from "@/modules/notifications/notification-sound-client";
import "@/modules/calls/ui/call-button.css";

const CallScreen = dynamic(() => loadView(() => import("./call-panel").then((m) => ({ default: m.CallScreen }))), { ssr: false });

const ringSchema = z.object({ call: z.string(), context: z.string(), by: z.string(), at: z.number(), quiet: z.boolean().optional() });
type Ring = z.infer<typeof ringSchema>;
const answerSchema = z.object({ call: z.string(), accept: z.boolean().optional() });
const callKind = z.enum(["page", "channel", "direct", "meeting"]);
const RING_MS = 30_000;
const RING_EVERY_MS = 3_000;

// `onAccept`: what covers the workspace goes before the call opens (the own
// full-screen presentation, where the card is only heard).
export function CallHost({ self, onAccept }: { self: { id: string; name: string; admin?: boolean }; onAccept?: () => void }) {
  const t = useT();
  const active = useSyncExternalStore(subscribeActiveCall, activeCall, serverActiveCall);
  const shown = moduleShownIn(useHiddenModules(), "calls");
  const [ring, setRing] = useState<Ring | null>(null);
  // Declined, answered elsewhere or over: whoever moved into the card is back
  // at their place afterwards.
  const card = useRef<HTMLDivElement>(null);
  const endRing = useCallback(() => {
    const el = card.current;
    const mark = el?.contains(document.activeElement) ? markFocus(el) : null;
    setRing(null);
    if (mark) requestAnimationFrame(() => returnFocus(mark, el));
  }, []);
  useWindowListener("flowplan:call-ring", (event) => {
    const incoming = ringSchema.safeParse("detail" in event ? event.detail : null).data;
    if (!incoming) return;
    setRing(incoming);
    // The desktop app (#955): a system notification with Accept / Decline
    // while its window is not in front.
    try {
      desktopApp()?.callRing?.(JSON.stringify({ ...incoming, quiet: !!incoming.quiet }));
    } catch {
      console.warn("Desktop call notification unavailable");
    }
  });
  // Answered on another device (or tab): the ring stops here.
  useWindowListener("flowplan:call-ring-stop", (event) => {
    const stopped = answerSchema.safeParse("detail" in event ? event.detail : null).data;
    if (stopped?.call && ring?.call === stopped.call) endRing();
    else if (stopped) setRing((current) => (current?.call === stopped.call ? null : current));
  });
  const [rawKind, id] = ring?.context.split(":") ?? [];
  const kind = callKind.safeParse(rawKind).data;
  const accept = useCallback(() => {
    if (!kind || !id) return;
    setRing(null);
    onAccept?.();
    // A page's call: the page opens beside it; a conversation's
    // call: the conversation.
    if (kind === "page") window.location.hash = `page=${id}`;
    else if (kind === "channel" || kind === "direct") window.location.hash = `chat/${id}`;
    joinCall({ kind, id }, self).catch(() => showError("unknown"));
  }, [kind, id, onAccept, self]);
  // Accept / Decline from the desktop app's notification: JSON text { call, accept }.
  useWindowListener("flowplan:call-answer", (event) => {
    if (!ring || !("detail" in event)) return;
    try {
      const answer = answerSchema.safeParse(JSON.parse(String(event.detail))).data;
      if (answer?.call !== ring.call) return;
      if (answer.accept) accept();
      else endRing();
    } catch {
      return;
    }
  });
  useSubscription(() => {
    const timer = ring ? window.setTimeout(endRing, RING_MS) : undefined;
    return () => window.clearTimeout(timer);
  }, [ring, endRing]);
  const ringing = shown && ring && kind && id && active?.key !== ring.context;
  // The ring's sound, again every few seconds – never when quiet.
  const audibleCall = ringing && !ring.quiet ? ring.call : null;
  useSubscription(() => {
    if (audibleCall === null) return () => {};
    const chosen = notificationSound();
    const sound = chosen === "off" ? "bell" : chosen;
    playNotificationSound(sound);
    const timer = window.setInterval(() => playNotificationSound(sound), RING_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [audibleCall]);
  // The keys for it, only while it rings. Heard before anything else, so they
  // work from the editor, a whiteboard, a dialog or a presentation alike.
  // Keys without a modifier and sequences, which somebody may have chosen,
  // come through the workspace's handler, which knows about typing.
  const rings = !!ringing;
  useSubscription(() => {
    if (!rings) return () => {};
    const release = holdRing((accepted) => {
      if (accepted) return accept();
      endRing();
      // Away from the card, which just vanishes; near what has the focus,
      // since an open dialog hides everything else.
      announce(t("Anruf abgelehnt.", "Call declined."), document.activeElement);
    });
    const key = (e: KeyboardEvent) => {
      // A new combination being recorded takes every key
      // (modules/app-shell/ui/keyboard-shortcuts.tsx): heard here first it still
      // records, heard there first it has taken this one and is done.
      if (e.defaultPrevented || e.repeat || e.isComposing || document.querySelector(".shortcut-recording")) return;
      const action = matchAction(e, true);
      if (!action || !answerRing(action)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => {
      release();
      window.removeEventListener("keydown", key, true);
    };
  }, [rings, accept, endRing, t]);
  const keyHints = useKeyboardHints();
  const declineKeys = keyHints.action("callDecline"),
    acceptKeys = keyHints.action("callAccept");
  const withKeys = !!(declineKeys || acceptKeys);
  const ringButton = "button compact pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:inset-[min(0rem,calc((100%-var(--control-touch))/2))_0] pointer-coarse:after:content-['']";
  return (
    <>
      {active && <CallScreen key={active.key} self={self} />}
      {ringing && (
        <div
          ref={card}
          className={cn("call-ring position-fixed right-[calc(1rem+var(--safe-right,0rem))] bottom-[calc(1rem+var(--safe-bottom,0rem))] z-(--z-toast) flex max-w-[min(26.25rem,calc(100vw-2rem-var(--safe-left,0rem)-var(--safe-right,0rem)))] items-center gap-2.5 rounded-md border border-border bg-popover px-3.5 py-3 text-foreground shadow-raised max-[47.99875rem]:right-[calc(0.75rem+var(--safe-right,0rem))] max-[47.99875rem]:bottom-[calc(max(var(--tab-bar-space,0rem),var(--safe-bottom,0rem))+0.75rem)] max-[47.99875rem]:left-[calc(0.75rem+var(--safe-left,0rem))] max-[47.99875rem]:max-w-none",
            withKeys && "min-[37.5625rem]:flex-wrap min-[37.5625rem]:justify-end",
            withKeys && "md:max-w-[min(35rem,calc(100vw-2rem-var(--safe-left,0rem)-var(--safe-right,0rem)))]",
          )}
          role="alert"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            endRing();
          }}
        >
          <PhoneCall size={20} aria-hidden />
          <span className={cn("min-w-0 flex-1", withKeys && "min-[37.5625rem]:flex-[1_1_calc(100%-2rem)]")}>
            {t(`${ring.by} ruft dich an.`, `${ring.by} is calling you.`)}
            {ring.quiet && <small className="text-secondary-text"> {t("(lautlos – bitte nicht stören)", "(silent – do not disturb)")}</small>}
          </span>
          <button type="button" className={ringButton} aria-keyshortcuts={keyHints.ariaAction("callDecline")} onClick={endRing}>
            {t("Ablehnen", "Decline")}
            {declineKeys && (
              <kbd className="text-sm opacity-80" aria-hidden>
                {declineKeys}
              </kbd>
            )}
          </button>
          <button type="button" className={cn(ringButton, "primary")} aria-keyshortcuts={keyHints.ariaAction("callAccept")} onClick={accept}>
            {t("Annehmen", "Accept")}
            {acceptKeys && (
              <kbd className="text-sm opacity-80" aria-hidden>
                {acceptKeys}
              </kbd>
            )}
          </button>
        </div>
      )}
    </>
  );
}
