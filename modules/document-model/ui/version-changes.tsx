"use client";
import { usePanelQuery } from "@/modules/ui/ui/query-boundary";
import { useT } from "@/modules/i18n/ui/i18n";
import { Select } from "@/modules/ui/ui/select";
import { useRef, useState } from "react";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { focusOn } from "@/modules/ui/ui/focus-after";
import { Modal, api } from "@/modules/ui/ui/ui";
import { TextChanges } from "./text-changes";
export { TextChanges };
import type { DatabaseChanges, DocumentChanges } from "@/modules/document-model/version-changes";

type Result = DocumentChanges | { kind: "database"; changes: DatabaseChanges };

// Shows what changed between a saved version and the current page, or
// between two saved versions: block by block, with word-level changes.
export function VersionChanges({
  pageId,
  rowId,
  snapshotId,
  label,
  versions = [],
  editable = false,
  onClose,
}: {
  // Paragraphs can be restored one by one (comparison with the current state).
  editable?: boolean;
  pageId: string;
  rowId?: string;
  snapshotId: string;
  label: string;
  // Other versions to compare with; empty compares with the current state.
  versions?: { id: string; label: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const [restoreError, setRestoreError] = useState("");
  const [against, setAgainst] = useState("");
  const [restored, setRestored] = useState(0);
  const base = rowId
    ? `/api/pages/${pageId}/rows/${rowId}/snapshots/${snapshotId}/changes`
    : `/api/pages/${pageId}/snapshots/${snapshotId}/changes`;
  const comparison = usePanelQuery(["version-changes", base, against, restored], (signal) =>
    api<Result>(`${base}${against ? `?against=${against}` : ""}`, undefined, {}, signal),
  );
  const pressed = useRef<{ dialog: Element | null; at: number } | null>(null);
  const [kept, setKept] = useState<Result | undefined>();
  const result = comparison.data ?? (comparison.isPending && !against ? kept : undefined);
  useLayoutSync(() => {
    const last = pressed.current;
    if (!last || comparison.isPending) return;
    pressed.current = null;
    if (!comparison.data) return;
    const buttons = last.dialog?.querySelectorAll<HTMLElement>(".diff-restore");
    const next = buttons?.length ? buttons[Math.min(last.at, buttons.length - 1)] : last.dialog?.querySelector<HTMLElement>(".version-diff");
    if (next) focusOn(next);
  }, [comparison.data, comparison.isPending]);
  const error = comparison.error?.message || restoreError;
  // One paragraph of the old version back into the document.
  const restore = async (text: string, after: string | null, replace: string | null, button: Element) => {
    if (pressed.current) return;
    const dialog = button.closest('[role="dialog"]');
    pressed.current = { dialog, at: [...(dialog?.querySelectorAll(".diff-restore") ?? [])].indexOf(button) };
    try {
      await api("/api/command", { action: "snapshot.restoreBlock", pageId, rowId: rowId || null, snapshotId, text, after, replace });
      setKept(result);
      setRestored((n) => n + 1);
      setRestoreError("");
    } catch (e) {
      pressed.current = null;
      setRestoreError(e instanceof Error ? e.message : String(e));
    }
  };
  const others = versions.filter((v) => v.id !== snapshotId);
  return (
    <Modal sheet open wide title={t(`Änderungen seit ${label}`, `Changes since ${label}`)} onClose={onClose}>
      {others.length > 0 && (
        <label className="version-compare flex flex-row items-center gap-fixed-8 mb-fixed-10">
          {t("Vergleichen mit", "Compare with")}
          <Select
            aria-label={t("Vergleichen mit", "Compare with")}
            value={against}
            onChange={(e) => {
              setRestoreError("");
              setAgainst(e.target.value);
            }}
          >
            <option value="">{t("Aktueller Stand", "Current state")}</option>
            {others.map((v) => (
              <option key={v.id} value={v.id}>
                {t("Version vom", "Version of")}{" "}{v.label}
              </option>
            ))}
          </Select>
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {restored > 0 && (
        <p role="status" className="muted small">
          {restored === 1 ? t("1 Absatz wiederhergestellt.", "1 paragraph restored.") : t(`${restored} Absätze wiederhergestellt.`, `${restored} paragraphs restored.`)}
        </p>
      )}
      {!result && !error && <p className="muted">{t("Vergleich wird geladen …", "Loading comparison …")}</p>}
      {result?.kind === "document" &&
        (result.changes === null ? (
          <p role="status">
            {result.limit === "size"
              ? t("Zu groß zum Vergleichen. Die Version lässt sich trotzdem wiederherstellen.", "Too large to compare. The version can still be restored.")
              : t("Zu viele Änderungen für eine Gegenüberstellung. Die Version lässt sich trotzdem wiederherstellen.", "Too many changes to compare. The version can still be restored.")}
          </p>
        ) : !result.changes.some((c) => c.type !== "same") ? (
          <p role="status">{t("Keine Textänderungen.", "No text changes.")}</p>
        ) : (
          <>
            {editable && !against && !restored && (
              <p className="muted small">
                {t("Einzelne Absätze lassen sich mit „Wiederherstellen“ zurückholen – der Rest bleibt, wie er ist.", "Single paragraphs can be brought back with “Restore” – the rest stays as it is.")}
              </p>
            )}
            <TextChanges changes={result.changes} words={result.words} onRestore={editable && !against ? restore : undefined} />
          </>
        ))}
      {result?.kind === "database" && (
        <DatabaseSummary changes={result.changes} />
      )}
    </Modal>
  );
}
function DatabaseSummary({ changes }: { changes: DatabaseChanges }) {
  const t = useT();
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <section>
        <h3>
          {title} ({items.length})
        </h3>
        <ul>
          {items.slice(0, 50).map((item, i) => (
            <li key={i}>{item}</li>
          ))}
          {items.length > 50 && <li>{t(`… und ${items.length - 50} weitere`, `… and ${items.length - 50} more`)}</li>}
        </ul>
      </section>
    );
  const empty =
    !changes.fields.added.length &&
    !changes.fields.removed.length &&
    !changes.fields.renamed.length &&
    !changes.rows.added.length &&
    !changes.rows.removed.length &&
    !changes.rows.changed.length;
  return (
    <div className="version-diff gap-fixed-6 max-h-[60vh] overflow-auto [font-size:var(--text-base)] database" role="group" aria-label={t("Datenbankänderungen", "Database changes")}>
      {empty && <p role="status">{t("Keine Änderungen seit dieser Version.", "No changes since this version.")}</p>}
      {list(t("Neue Eigenschaften", "New properties"), changes.fields.added)}
      {list(t("Entfernte Eigenschaften", "Removed properties"), changes.fields.removed)}
      {list(t("Umbenannte Eigenschaften", "Renamed properties"), changes.fields.renamed)}
      {list(t("Neue Einträge", "New records"), changes.rows.added)}
      {list(t("Entfernte Einträge", "Removed records"), changes.rows.removed)}
      {list(
        t("Geänderte Einträge", "Changed records"),
        changes.rows.changed.map((c) => `${c.title}: ${c.fields.join(", ")}`),
      )}
    </div>
  );
}
