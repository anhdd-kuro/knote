"use client";
// The draft of stored settings: it follows them while untouched; once
// something was changed it stays, also when they change elsewhere meanwhile
// (`stale`, said by <DraftConflict>).
import { useEffectEvent, useState } from "react";
import { useSubscription } from "@/modules/ui/ui/effects";
import { useT } from "@/modules/i18n/ui/i18n";

export function useStoredDraft<T>(stored: T) {
  const now = JSON.stringify(stored);
  const [draft, setDraft] = useState(stored),
    [base, setBase] = useState(now);
  const mine = JSON.stringify(draft),
    dirty = mine !== base;
  const reload = () => {
    setBase(now);
    setDraft(stored);
  };
  // While rendering, so the old values never show.
  if (now !== base && (!dirty || mine === now)) reload();
  return { draft, setDraft, dirty, stale: dirty && now !== base, reload };
}

// The form's word to the dialog around it (Modal's `dirty`).
export function useReportDirty(dirty: boolean, onDirty: ((dirty: boolean) => void) | undefined) {
  const report = useEffectEvent((value: boolean) => onDirty?.(value));
  useSubscription(() => {
    report(dirty);
    return () => report(false);
  }, [dirty]);
}

export function DraftConflict({ onReload }: { onReload: () => void }) {
  const t = useT();
  return (
    <div className="filter-conflict p-fixed-12 m-[theme(--spacing-fixed-12)_0]" role="alert">
      <p>{t("Diese Einstellungen wurden inzwischen geändert. Dein Entwurf bleibt erhalten.", "These settings were changed in the meantime. Your draft is kept.")}</p>
      <button type="button" className="button compact" onClick={onReload}>
        {t("Entwurf verwerfen und neu laden", "Discard draft and reload")}
      </button>
    </div>
  );
}
