"use client";
// The one toast of the app: confirmations, errors (with "Retry") and undo
// offers ("… gelöscht · Rückgängig"). Rendered once by the workspace shell
// (<Toaster/>); everything else calls showToast()/showUndo().
//
// - Undo offers stay about 6 s, longer while the pointer or the focus is on
//   the toast. Mod+Z (⌘Z on Apple devices, Ctrl+Z elsewhere) takes the change
//   back while the offer is visible – unless the focus is in a text field or
//   the editor, where Mod+Z keeps undoing typing.
// - Two live regions that always exist: polite for confirmations and undo,
//   assertive for errors, so screen readers announce every toast.
// - On phones the toast sits above the tab bar and the safe area
//   (app/globals.css, .toast).
// - Rendered into <body>, outside the workspace shell (#683): the shell is
//   inert while presenting or switching workspaces, and the toast stays
//   readable and clickable above the presentation and the viewers
//   (--z-toast); into the element shown full screen while there is one.
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowCounterClockwise, Check, Copy, Info, WarningCircle, X } from "@phosphor-icons/react";
import { CopyByHand } from "./clipboard-fallback";
import { useT } from "@/modules/i18n/ui/i18n";
import { useKeyboardHints } from "@/modules/ui/keyboard-hints";
import { eventMatches } from "@/modules/ui/keymap";
import { tr } from "@/modules/i18n/locale-tag";
import { isUndoSink } from "@/modules/ui/system-undo";

// "note": something to know that is no success (no tick).
export type ToastTone = "info" | "note" | "error" | "undo";
export type ToastInput = {
  text: string;
  detail?: string;
  tone?: ToastTone;
  // A button in the toast ("Retry", "Undo").
  action?: { label: string; run: () => void };
  // Milliseconds until it goes (paused while hovered or focused).
  duration?: number;
  // A text to select and copy by hand (modules/ui/ui/copy-refused.tsx).
  copy?: string;
  // Stands until it is dealt with ("Not saved"): another message covers it
  // only for as long as that one shows.
  stays?: boolean;
  // About the missing connection: goes once it is back.
  offline?: boolean;
};
type Shown = ToastInput & { id: number; tone: ToastTone };

export const UNDO_MS = 6000;
export const UNDO_COMBO = "Mod+Z";
let current: Shown | null = null;
// The message that stays, while another one covers it.
let covered: Shown | null = null;
let serial = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showToast(input: ToastInput) {
  covered = input.stays ? null : current?.stays ? current : covered;
  current = { ...input, tone: input.tone || "info", id: ++serial };
  emit();
  return current.id;
}
export function dismissToast(id?: number) {
  if (id !== undefined && covered?.id === id) covered = null;
  if (id !== undefined && current?.id !== id) return;
  current = covered;
  covered = null;
  emit();
}
// "… gelöscht · Rückgängig": undo() takes the change back.
export function showUndo<R>(message: string, undo: () => R) {
  let used = false;
  return showToast({
    text: message,
    tone: "undo",
    duration: UNDO_MS,
    action: {
      label: tr("Rückgängig", "Undo"),
      run: () => {
        if (used) return;
        used = true;
        Promise.resolve(undo()).catch((error) => {
          throw error;
        });
      },
    },
  });
}
// The number of the last toast: callers that show their own confirmation
// only do so when no undo offer appeared meanwhile.
export const toastSerial = () => serial;
export const undoShownSince = (since: number) => serial > since && current?.tone === "undo";
export const currentToast = () => current;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// Typing somewhere: Mod+Z belongs to that field.
const typingIn = (el: Element | null) =>
  el instanceof HTMLElement && !isUndoSink(el) && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

// A wide button leaves a longer message a narrow column on phones: the button
// goes below it there (app/globals.css). "Undo" stays beside its message.
const stacks = (toast: Shown) => !!toast.action && toast.action.label.length > 12 && toast.text.length > 24;

export function Toaster() {
  const t = useT();
  const keyHints = useKeyboardHints();
  const toast = useSyncExternalStore(subscribe, currentToast, () => null);
  const ref = useRef<HTMLDivElement>(null);
  const [pausedId, setPausedId] = useState<Shown["id"] | null>(null);
  const paused = pausedId === toast?.id;
  // Where it is rendered: <body>, or the element shown full screen (the
  // presentation) – the top layer covers everything outside it.
  const [host, setHost] = useState<Element | null>(null);
  useSubscription(() => {
    const place = () => setHost(document.fullscreenElement ?? document.body);
    place();
    document.addEventListener("fullscreenchange", place);
    return () => document.removeEventListener("fullscreenchange", place);
  }, []);
  // Over a chat the toast stands above the message field, not on it: the
  // field grows with its text and moves with the keyboard.
  useLayoutSync(() => {
    const el = ref.current;
    // Placed anew for each toast and each host (fullscreen or not).
    if (!el || !toast || !host) return;
    const place = () => {
      const docked = document.documentElement.classList.contains("keyboard-docked");
      const base = docked ? el.offsetTop : el.offsetTop + el.offsetHeight;
      const own = el.getBoundingClientRect();
      let lift = 0;
      for (const field of document.querySelectorAll("[data-toast-above]")) {
        const box = field.getBoundingClientRect();
        if (box.height && box.left < own.right && box.right > own.left && box.top < base && box.bottom > base - el.offsetHeight) lift = Math.max(lift, base - box.top + 8);
      }
      el.style.setProperty("--toast-lift", `${Math.round(lift)}px`);
    };
    place();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    document.querySelectorAll("[data-toast-above]").forEach((field) => watch?.observe(field));
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [toast, host]);
  // The timer: restarts for each toast, waits while paused.
  useSubscription(() => {
    if (!toast || paused) return () => {};
    const timer = setTimeout(() => dismissToast(toast.id), toast.duration ?? (toast.tone === "error" ? 8000 : 5000));
    return () => clearTimeout(timer);
  }, [toast, paused]);
  const run = (shown: Shown) => close(shown, shown.action?.run);
  // Mod+Z while an undo offer is visible.
  useSubscription(() => {
    if (toast?.tone !== "undo" || !toast.action) return () => {};
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !eventMatches(e, UNDO_COMBO, keyHints.mac)) return;
      const focus = document.activeElement;
      if (typingIn(focus) && !ref.current?.contains(focus)) return;
      e.preventDefault();
      e.stopPropagation();
      run(toast);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [toast, keyHints.mac]);
  function close(shown: Shown, then?: () => void) {
    // The focus was on the toast: it goes back to the page instead of the body.
    const hadFocus = ref.current?.contains(document.activeElement);
    dismissToast(shown.id);
    then?.();
    if (hadFocus) document.querySelector("main")?.focus({ preventScroll: true });
  }
  const combo = keyHints.keys(UNDO_COMBO);
  const body = toast && (
    <div
      ref={ref}
      key={toast.id}
      className={`toast toast-${toast.tone}${toast.tone === "error" ? " toast-error" : ""}${stacks(toast) ? " toast-stacks" : ""}`}
      onPointerEnter={(e) => { if (e.pointerType !== "touch" && window.matchMedia("(hover: hover)").matches) setPausedId(toast.id); }}
      onPointerLeave={() => setPausedId(null)}
      onFocus={() => setPausedId(toast.id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setPausedId(null);
      }}
    >
      {toast.tone === "error" ? (
        <WarningCircle size={18} weight="fill" aria-hidden="true" />
      ) : toast.tone === "undo" ? (
        <ArrowCounterClockwise size={18} aria-hidden="true" />
      ) : toast.copy !== undefined ? (
        <Copy size={18} aria-hidden="true" />
      ) : toast.tone === "note" ? (
        <Info size={18} aria-hidden="true" />
      ) : (
        <Check size={18} aria-hidden="true" />
      )}
      {toast.copy !== undefined ? (
        <span className="toast-text">
          <span>{toast.text}</span>
          <CopyByHand text={toast.copy} />
        </span>
      ) : toast.detail ? (
        <span className="toast-text">
          <strong>{toast.text}</strong>
          <span>{toast.detail}</span>
        </span>
      ) : (
        <span className="toast-message">{toast.text}</span>
      )}
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          aria-keyshortcuts={toast.tone === "undo" ? (keyHints.mac ? "Meta+Z" : "Control+Z") : undefined}
          onClick={() => run(toast)}
        >
          {toast.action.label}
          {toast.tone === "undo" && combo && (
            <kbd className="toast-kbd" aria-hidden="true">
              {combo}
            </kbd>
          )}
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={t("Meldung schließen", "Close message")}
        onClick={() => close(toast)}
      >
        <X size={16} />
      </button>
    </div>
  );
  if (!host) return null;
  return createPortal(
    <>
      <div className="toast-live" role="status" aria-live="polite" aria-atomic="true">
        {toast && toast.tone !== "error" ? body : null}
      </div>
      <div className="toast-live" role="alert" aria-live="assertive" aria-atomic="true">
        {toast && toast.tone === "error" ? body : null}
      </div>
    </>,
    host,
  );
}
