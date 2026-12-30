"use client";
// Enter during a composition stays with the input method in every field
// (modules/ui/composing-enter.ts), mounted once (app/layout.tsx).
import { useSubscription } from "@/modules/ui/ui/effects";
import { installComposingEnter } from "@/modules/ui/composing-enter";

export function ComposingEnter() {
  useSubscription(() => installComposingEnter(), []);
  return null;
}
