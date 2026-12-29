"use client";
import { tr } from "@/modules/i18n/locale-tag";
import { copyOrShow } from "@/modules/ui/ui/copy-refused";
import { showToast } from "@/modules/ui/ui/toast";
import { reportBackgroundError } from "./database-action";

// Two people wrote the same text at once (a sticky note, a cell of a
// spreadsheet, a text on a slide) and the other one's stayed: told to the
// person whose text went, with it to copy.
export function tellOverwritten(typed: string) {
  if (!typed.trim()) return;
  showToast({
    tone: "error",
    text: tr("Jemand hat gleichzeitig denselben Text geändert. Deiner wurde ersetzt:", "Someone changed the same text at the same time. Yours was replaced:"),
    detail: typed.length > 120 ? `${typed.slice(0, 120)}…` : typed,
    action: { label: tr("Kopieren", "Copy"), run: () => { copyOrShow(typed).catch(reportBackgroundError); } },
    duration: 30_000,
  });
}
