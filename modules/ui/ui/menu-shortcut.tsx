"use client";
import { useKeyboardHints } from "@/modules/ui/keyboard-hints";

type Shortcut = string | { label: string; keys: string };
export const isCombo = (combo: Shortcut | undefined): combo is string => typeof combo === "string";
export function MenuShortcut({ combo }: { combo: Shortcut }) {
  const hints = useKeyboardHints();
  const keys = isCombo(combo) ? hints.keys(combo) : hints.visible ? combo.label : "";
  return keys ? <kbd className="block-menu-shortcut" aria-hidden>{keys}</kbd> : null;
}
