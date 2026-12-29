"use client";
import { useEffectEvent } from "react";
import { addBackCloser } from "@/modules/ui/back-layers";
import { useSubscription } from "./effects";

// For every popover, menu or panel made by hand (no Radix, not aria-modal):
// while `open`, back – the app's gesture or button, the browser's on a phone
// – closes it with `close` instead of the page or the sheet under it. What
// Escape does there is what back does.
export function useBackLayer(open: boolean, close: () => void) {
  const closeLayer = useEffectEvent(close);
  useSubscription(() => (open ? addBackCloser(() => closeLayer()) : () => {}), [open]);
}
