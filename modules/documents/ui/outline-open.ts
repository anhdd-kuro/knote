"use client";
// Whether the table of contents (./document-outline.tsx) is open: in a file of
// its own, because the top bar shows the choice too and comes without the editor.
import { useState } from "react";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";

const KEY = "flowplan.outline";

const OUTLINE_EVENT = "flowplan:outline-open";

// Opens or closes the list beside the text in every place that shows the
// choice: the editor's own button and the page menu's "Inhaltsverzeichnis".
function setOutlineOpen(open: boolean) {
  try {
    localStorage.setItem(KEY, open ? "1" : "0");
  } catch {}
  window.dispatchEvent(new CustomEvent(OUTLINE_EVENT, { detail: open }));
}

export function useOutlineOpen(): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  useLayoutSync(() => {
    try {
      setOpen(window.localStorage.getItem(KEY) === "1");
    } catch {}
  }, []);
  useSubscription(() => {
    const changed = (event: Event) => setOpen(event instanceof CustomEvent && event.detail === true);
    window.addEventListener(OUTLINE_EVENT, changed);
    return () => window.removeEventListener(OUTLINE_EVENT, changed);
  }, []);
  return [open, setOutlineOpen];
}
