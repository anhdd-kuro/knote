"use client";
// "Vokabular" in a database's "…" menu (#1799, modules/document-model/vocabulary.ts): the
// switch that marks its records' titles and aliases in the workspace, and
// how the marks look; and in which spaces they show (#1879). Everything is
// saved right away.
import { useContext, useRef, useState } from "react";
import { aliasField } from "@/modules/shared/aliases";
import { mentionColorCandidates } from "@/modules/document-model/mention-colors";
import { OPTION_COLORS } from "@/modules/shared/option-colors";
import type { Field } from "@/modules/shared/types";
import { VOCABULARY_STYLES, vocabularyClass, vocabularyColorField, type VocabularySettings, type VocabularyStyle, type ShownVocabularySettings } from "@/modules/document-model/vocabulary";
import { childSpaces, rootSpaces, spaceDescendants } from "@/modules/workspaces/subspace-tree";
import { colorLabel } from "@/modules/document-model/ui/color-label";
import { DatabaseLabelsContext } from "@/modules/database-model/ui/database-picker";
import { useT } from "@/modules/i18n/ui/i18n";
import { cn } from "@/modules/ui/cn";
import { ColorSwatch } from "@/modules/ui/ui/color-swatch";
import { focusKeys, tabStop } from "@/modules/ui/ui/choice-keys";
import { Select } from "@/modules/ui/ui/select";
import { reportError } from "@/modules/ui/ui/ui";
import { SwitchRow } from "@/modules/settings-kit/ui/settings-ui";
import { refreshVocabulary } from "./vocabulary-store";

export function DatabaseVocabulary({
  spaceId,
  fields,
  vocabulary,
  editable,
  save,
}: {
  // The database's own space: chosen first.
  spaceId: string;
  fields: Field[];
  vocabulary: ShownVocabularySettings | undefined;
  editable: boolean;
  save: (patch: { vocabulary: VocabularySettings | null }) => Promise<boolean>;
}) {
  const t = useT();
  // A reload for the previous choice can arrive while the next one is
  // being saved. Keep showing the latest selection until its own reload.
  const [draft, setDraft] = useState<{ next: ShownVocabularySettings | null } | null>(null);
  const now = draft ? (draft.next ?? undefined) : vocabulary;
  const pending = useRef(Promise.resolve());
  const change = (next: ShownVocabularySettings | null) => {
    const edit = { next };
    setDraft(edit);
    let sent: VocabularySettings | null = null;
    if (next) {
      const { otherSpaces: _told, ...settings } = next;
      sent = settings;
    }
    const write = async () => {
      try {
        if (await save({ vocabulary: sent })) refreshVocabulary().catch(reportError);
      } finally {
        setDraft((current) => current === edit ? null : current);
      }
    };
    pending.current = pending.current.then(write, write);
    return pending.current;
  };
  const styles = {
    background: t("Hintergrund", "Background"),
    solid: t("Durchgezogene Linie", "Solid line"),
    dashed: t("Gestrichelte Linie", "Dashed line"),
    dotted: t("Gepunktete Linie", "Dotted line"),
    wavy: t("Wellenlinie", "Wavy line"),
  } satisfies Record<VocabularyStyle, string>;
  const candidates = mentionColorCandidates(fields);
  const colorField = vocabularyColorField(fields, now);
  return (
    <div className="display-grid gap-4">
      <SwitchRow
        label={t("Diese Datenbank ist ein Vokabular", "This database is a vocabulary")}
        description={
          aliasField(fields)
            ? t(
                "Titel und Aliasse der Einträge werden markiert, wo sie in Texten stehen. Beim Überfahren oder Antippen erscheint der Inhalt des Eintrags als Erklärung. Das sehen alle, die diese Datenbank lesen dürfen.",
                "The titles and aliases of the records are marked wherever they stand in texts. Hovering or tapping them shows the record's content as the explanation. Everyone who may read this database sees them.",
              )
            : t(
                "Die Titel der Einträge werden markiert, wo sie in Texten stehen. Beim Überfahren oder Antippen erscheint der Inhalt des Eintrags als Erklärung. Für Synonyme gibt es die Eigenschaft „Aliasse“. Das sehen alle, die diese Datenbank lesen dürfen.",
                "The titles of the records are marked wherever they stand in texts. Hovering or tapping them shows the record's content as the explanation. For synonyms, add the “Aliases” property. Everyone who may read this database sees them.",
              )
        }
        checked={!!now}
        disabled={!editable}
        onChange={(on) => { change(on ? { style: "dotted" } : null).catch(reportError); }}
      />
      {now && (
        <>
          <SwitchRow
            label={t("Auch mit -s am Ende markieren", "Also mark with an -s at the end")}
            description={t("„Teams“ gehört dann zu „Team“ und „APIs“ zu „API“, ohne eigene Aliasse.", "“Teams” then belongs to “Team” and “APIs” to “API”, without aliases of their own.")}
            checked={!!now.plural}
            disabled={!editable}
            onChange={(on) => {
              const { plural: _off, ...rest } = now;
              change(on ? { ...rest, plural: true } : rest).catch(reportError);
            }}
          />
          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={!editable}>
            <legend className="mb-2 p-0 text-md font-semibold">{t("Markierung", "Mark")}</legend>
            {/* Saved for everyone: the arrow keys only move, Space chooses. */}
            <div className="flex flex-wrap gap-2" onKeyDown={focusKeys}>
              {VOCABULARY_STYLES.map((style) => (
                <label
                  key={style}
                  data-active={now.style === style || undefined}
                  className="m-0 inline-flex cursor-pointer flex-row items-center gap-2 rounded-(--radius-sm) border border-border px-3 py-1.5 text-md data-active:border-ring"
                >
                  <input type="radio" name="vocabulary-style" className="m-0" checked={now.style === style} onChange={() => { change({ ...now, style }).catch(reportError); }} />
                  <span className={vocabularyClass(style, now.color)}>{styles[style]}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="m-0 min-w-0 border-0 p-0" disabled={!editable}>
            <legend className="mb-2 p-0 text-md font-semibold">{t("Farbe", "Colour")}</legend>
            <div className="flex flex-wrap gap-2.5" role="radiogroup" aria-label={t("Farbe", "Colour")} onKeyDown={focusKeys}>
              {[undefined, ...OPTION_COLORS].map((color, i, all) => {
                const name = color ? colorLabel(color, t) : t("Ohne Farbe", "No colour");
                return (
                  <ColorSwatch
                    key={color ?? "none"}
                    tabIndex={tabStop(i, all.indexOf(now.color))}
                    color={color}
                    name={name}
                    checked={now.color === color}
                    onChoose={() => {
                      if (now.color !== color) change({ ...now, color }).catch(reportError);
                    }}
                  />
                );
              })}
            </div>
          </fieldset>
          {candidates.length > 0 && (
            <label className="m-0 display-grid gap-1.5">
              {t("Farbe je Begriff nach", "Colour of each term by")}
              <Select
                disabled={!editable}
                value={colorField?.id ?? ""}
                onChange={(e) => {
                  const { colorField: _old, ...rest } = now;
                  change(e.target.value ? { ...rest, colorField: e.target.value } : rest).catch(reportError);
                }}
              >
                <option value="">{t("Alle in derselben Farbe", "All in the same colour")}</option>
                {candidates.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <VocabularySpaces spaceId={spaceId} value={now} editable={editable} onChange={(next) => { change(next).catch(reportError); }} />
        </>
      )}
    </div>
  );
}

const SCOPE_ROW = "m-0 flex min-h-6 flex-row items-center gap-2 text-md font-normal pointer-coarse:min-h-11 [&>input]:m-0 [&>input]:size-4 [&>input]:flex-none";

// "Gilt": in the whole workspace, or in chosen spaces with their sub-spaces.
function VocabularySpaces({ spaceId, value, editable, onChange }: { spaceId: string; value: ShownVocabularySettings; editable: boolean; onChange: (next: ShownVocabularySettings) => void }) {
  const t = useT();
  const { spaces: all } = useContext(DatabaseLabelsContext);
  // The last one unticked: asked for another, nothing is saved.
  const [none, setNone] = useState(false);
  // Nothing is marked in encrypted spaces.
  const spaces = all.filter((s) => !s.encrypted);
  const chosen = none ? [] : (value.spaces ?? []);
  const { spaces: _spaces, otherSpaces: _others, ...rest } = value;
  const tree: { id: string; name: string; depth: number; above: boolean }[] = [];
  const add = (list: typeof spaces, depth: number, above: boolean) => {
    for (const s of list) {
      tree.push({ id: s.id, name: s.name, depth, above });
      add(childSpaces(spaces, s.id), depth + 1, above || chosen.includes(s.id));
    }
  };
  add(rootSpaces(spaces), 0, false);
  const toggle = (id: string, on: boolean) => {
    const below = new Set(spaceDescendants(spaces, id).map((s) => s.id));
    const next = on ? [...chosen.filter((x) => !below.has(x)), id] : chosen.filter((x) => x !== id);
    setNone(!next.length && !value.otherSpaces);
    if (next.length || value.otherSpaces) onChange({ ...value, spaces: next });
  };
  return (
    <fieldset className="m-0 display-grid min-w-0 gap-1 border-0 p-0" disabled={!editable}>
      <legend className="mb-2 p-0 text-md font-semibold">{t("Gilt", "Applies")}</legend>
      <label className={SCOPE_ROW}>
        <input
          type="radio"
          name="vocabulary-scope"
          checked={!value.spaces}
          onChange={() => {
            setNone(false);
            onChange(rest);
          }}
        />
        {t("Im ganzen Arbeitsbereich", "In the whole workspace")}
      </label>
      <label className={SCOPE_ROW}>
        <input
          type="radio"
          name="vocabulary-scope"
          checked={!!value.spaces}
          onChange={() => onChange({ ...rest, spaces: spaces.some((s) => s.id === spaceId) ? [spaceId] : spaces.slice(0, 1).map((s) => s.id) })}
        />
        {t("Nur in ausgewählten Bereichen", "Only in chosen spaces")}
      </label>
      {value.spaces && (
        <div className="display-grid max-h-65 gap-1 overflow-auto ps-6.25" role="group" aria-label={t("Bereiche", "Spaces")}>
          {tree.map((s) => (
            <label key={s.id} className={cn(SCOPE_ROW, ["", "ps-6.25", "ps-12.5", "ps-18.75"][Math.min(s.depth, 3)])} data-depth={Math.min(s.depth, 3) || undefined}>
              <input type="checkbox" checked={s.above || chosen.includes(s.id)} disabled={s.above} onChange={(e) => toggle(s.id, e.target.checked)} />
              <span className="min-w-0 wrap-anywhere">{s.name}</span>
            </label>
          ))}
          {!chosen.length && !value.otherSpaces && (
            <p className="muted m-0" role="status">
              {t("Wähle mindestens einen Bereich.", "Choose at least one space.")}
            </p>
          )}
          {value.otherSpaces && <p className="muted m-0">{t("Gilt außerdem in Bereichen, die du nicht siehst oder die im Papierkorb liegen.", "Also applies in spaces you cannot see or that are in the trash.")}</p>}
        </div>
      )}
    </fieldset>
  );
}
