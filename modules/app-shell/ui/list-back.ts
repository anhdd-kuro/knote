"use client";
// The top bar's arrow on phones while a mail or a meeting is open
// (modules/app-shell/list-back.ts): to its list.
import { useMemo } from "react";
import { goToStep, replaceHash } from "@/modules/settings-kit/history-nav";
import { listBackTarget } from "@/modules/app-shell/list-back";
import { noteViewDirection } from "@/modules/settings-kit/view-direction";
import { useHistorySteps, type HistoryBack } from "@/modules/settings-kit/ui/history-buttons";
import { useT } from "@/modules/i18n/ui/i18n";

export function useListBack(): HistoryBack | undefined {
  const t = useT();
  const { current, back } = useHistorySteps();
  return useMemo(() => {
    const target = listBackTarget(current, back);
    if (!target) return undefined;
    const go = () => {
      noteViewDirection("back");
      if (target.step) goToStep(target.step);
      else replaceHash(`#${target.hash}`);
    };
    return { label: t("Zurück zur Liste", "Back to the list"), go };
  }, [current, back, t]);
}
