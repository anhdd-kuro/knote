"use client";
// Links and tape on a sheet moved with the arrow keys: shown at once, saved
// when the keys rest or the focus leaves, as every save is a command to the
// server.
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { useSubscription } from "@/modules/ui/ui/effects";
import { useCallback, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { PageSize } from "@/modules/shared/ink/coords";
import { boxByKey, type SheetBox } from "@/modules/notebooks/notebook-organize-model";

const RESTS = 500;

export function useKeyMoves<T extends SheetBox & { id: string }>(size: PageSize, save: (item: T) => void) {
  const [moved, setMoved] = useState<T | null>(null);
  const now = useRef<T | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useLiveRef(save);
  // Forgets a move not saved yet, for what is deleted next.
  const drop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const item = now.current;
    now.current = null;
    if (item) setMoved(null);
    return item;
  }, []);
  const settle = useCallback(() => {
    const item = drop();
    if (item) saving.current?.(item);
  }, [drop, saving]);
  useSubscription(() => settle, [settle]);
  // `min`: the smallest side Shift with an arrow leaves (none: only moves).
  const onKeyDown = (event: ReactKeyboardEvent, stored: T, min?: number) => {
    // Used already: the arrows move the ink that is selected.
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (now.current && now.current.id !== stored.id) settle();
    const next = boxByKey(now.current ?? stored, size, event, min);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    now.current = next;
    setMoved(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(settle, RESTS);
  };
  return { moved, settle, drop, onKeyDown };
}
