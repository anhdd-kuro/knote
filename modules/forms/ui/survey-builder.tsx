"use client";
import { z } from "zod";
import { isOneOf } from "@/modules/shared/is-one-of";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import type { CommandRunner } from "@/modules/platform/command-runner";
import { DatePart } from "@/modules/ui/ui/date-part";
import { translate, type Locale } from "@/modules/i18n/i18n";
import { useEffectEvent, useMemo, useRef, useState, useId } from "react";
import { flushSync } from "react-dom";
import { ArrowDown, ArrowUp, Plus, Rows, Trash, Article } from "@phosphor-icons/react";
import { CopyButton } from "@/modules/ui/ui/confirm-button";
import { useT, useLocale } from "@/modules/i18n/ui/i18n";
import { ConditionEditor, QuestionEditor, typeInfo, type Texts } from "./survey-question-editor";
import { NumberInput } from "@/modules/ui/ui/number-field";
import { choiceKeys, tabStop } from "@/modules/ui/ui/choice-keys";
import { colorLabel } from "@/modules/document-model/ui/color-label";
import { useReportDirty } from "@/modules/ui/ui/settings-draft";
import { dismissToast, showUndo } from "@/modules/ui/ui/toast";
import { SurveyRunner } from "./survey-runner";
import { SurveyResults } from "./survey-results";
import { isQuestion, newItemId, newQuestion, questionFields, surveySchema, type Survey, type SurveyItem, type SurveyQuestion, type SurveyType, surveyDraft, type QuestionGap } from "@/modules/database-model/survey";
import { byFieldOrder, formConfigSchema, formRedirect, SCALE_MAX, SCALE_MIN, type FormConfig } from "@/modules/database-model/form-settings";
import { validRedirect } from "@/modules/database-model/form-logic";
import { FormFollowUpSettings } from "./form-logic-editor";
import type { Field, Row } from "@/modules/shared/types";
import { cn } from "@/modules/ui/cn";
import { SURVEY_ACCENTS } from "./survey-accents";
import { REQUIRED, TEXT_LABEL } from "./survey-parts";
import { FormTextInput } from "./form-text-input";
import { formLink } from "@/modules/forms/form-paths";
import type { FormSettings } from "@/modules/forms/forms";
import { PublicSharingNote, usePublicSharing } from "@/modules/publishing/ui/public-sharing-note";

// Labels in the editor and the settings stack their text over the field.
const LABELS = "[&_label]:display-grid [&_label]:gap-1 [&_label.checkbox-label]:flex";
// The editor pane next to the outline: scrolls on its own, not when narrow.
const EDITOR = cn("display-grid min-h-0 min-w-0 gap-3 overflow-y-auto overscroll-contain pt-0.5 pr-1.5 pb-0.5 pl-0.5 builder-narrow:overflow-visible", LABELS);
// The settings tab: every group boxed, also those of FormFollowUpSettings.
const SETTINGS = cn(
  "display-grid gap-3 [&_fieldset]:m-0 [&_fieldset]:display-grid [&_fieldset]:gap-1.5 [&_fieldset]:rounded-md [&_fieldset]:border [&_fieldset]:border-solid [&_fieldset]:border-border [&_fieldset]:px-3 [&_fieldset]:py-2.5 [&_legend]:px-1 [&_legend]:py-0 [&_legend]:font-semibold",
  LABELS,
);
// A button under the outline: add a question, a text block, a page break.
const ADD = "flex items-center justify-start gap-2 rounded-control px-2.5 py-2 text-md font-semibold text-secondary-text";
const ADD_HOVER = "[&:hover]:bg-surface [&:hover]:text-foreground";
// The line over a page break, a text block or a question in the editor.
const EYEBROW = "m-0 flex items-center gap-1.5 text-sm font-semibold text-muted-foreground";
type Form = FormSettings | null;
const savedSurvey = z.object({ fields: z.record(z.string(), z.string()) });

// A survey made from an existing form: its questions as survey questions.
function surveyFromForm(fields: Field[], config: FormConfig, de: Locale) {
  if (config.survey?.items.length) {
    const texts: Texts = {};
    for (const item of config.survey.items)
      if (isQuestion(item)) {
        const f = fields.find((x) => x.id === item.field);
        texts[item.id] = { title: item.title || f?.name || "", options: f?.options };
      }
    return { survey: config.survey, texts };
  }
  const survey = surveySchema.parse({ enabled: true });
  const texts: Texts = {};
  const asked = fields
    .filter((f) => !config.hiddenFields.includes(f.id))
    .sort(byFieldOrder(config.fieldOrder));
  for (const f of asked) {
    if (!isOneOf(["text", "number", "select", "multiselect", "email", "phone", "url", "date", "files"], f.type)) continue;
    const style = config.questionStyles?.[f.id];
    const type: SurveyType =
      f.type === "text"
        ? style === "long"
          ? "long"
          : "short"
        : f.type === "select"
          ? style === "buttons"
            ? "single"
            : "dropdown"
          : f.type === "multiselect"
            ? "multiple"
            : f.type === "number"
              ? style === "scale"
                ? "scale"
                : "number"
              : f.type === "files"
                ? "file"
                : f.type;
    const { question } = newQuestion(type, de);
    const q: SurveyQuestion = { ...question, field: f.id, title: f.name, required: config.requiredFields.includes(f.id), description: config.descriptions[f.id] || "", ...(type === "scale" && { min: SCALE_MIN, max: SCALE_MAX, minLabel: "", maxLabel: "" }) };
    survey.items.push(q);
    texts[q.id] = { title: f.name, options: f.options };
  }
  return { survey, texts };
}

// The survey builder: questions with their types and options, conditions,
// pages, a preview, settings, sharing and results – saved in one step.
export function SurveyBuilder({
  pageTitle,
  fields,
  version,
  form,
  rows,
  editable,
  act,
  members = [],
  onForm,
  onDirty,
}: {
  pageTitle: string;
  fields: Field[];
  version: number;
  form: Form;
  rows: Row[];
  editable: boolean;
  act: (body: Parameters<CommandRunner>[1]) => ReturnType<CommandRunner>;
  // Workspace members who can be told about new answers.
  members?: { id: string; name: string }[];
  // The survey became an ordinary form again (#1740).
  onForm: () => void;
  // Something that closing would lose: a question that is not finished.
  onDirty?: (dirty: boolean) => void;
}) {
  const t = useT();
  const de = useLocale();
  const config = form?.config;
  const [initial] = useState(() => surveyFromForm(fields, config ?? formConfigSchema.parse({}), de));
  const [survey, setSurvey] = useState<Survey>({ ...initial.survey, enabled: true });
  const [texts, setTexts] = useState<Texts>(initial.texts);
  const [formTexts, setFormTexts] = useState({
    title: config?.title || "",
    description: config?.description || "",
    submitLabel: config?.submitLabel || t("Absenden", "Submit"),
    successTitle: config?.successTitle || t("Vielen Dank!", "Thank you!"),
    successMessage: config?.successMessage || "",
    // Shared with ordinary forms; an older survey's own redirect moves here.
    redirectUrl: config ? formRedirect(config)?.url || "" : "",
    redirectDelay: config?.redirectUrl ? config.redirectDelay : 3,
    confirmation: config?.confirmation || { enabled: false, subject: "", message: "" },
    notifyMembers: config?.notifyMembers || [],
  });
  const followUpValid = validRedirect(formTexts.redirectUrl);
  const [selected, setSelected] = useState<string | null>(initial.survey.items[0]?.id ?? null);
  const [tab, setTab] = useState<"questions" | "preview" | "settings" | "share" | "results">("questions");
  const tabsId = useId();
  const accentId = useId();
  const panel = { role: "tabpanel", id: `${tabsId}-panel`, "aria-labelledby": `${tabsId}-${tab}` };
  const [picker, setPicker] = useState(!initial.survey.items.length);
  // Saved automatically shortly after the last change. Turning a form into a
  // survey is one (the form's text says so); opening a survey changes nothing.
  const [revision, setRevision] = useState(editable && !config?.survey?.enabled ? 1 : 0);
  const [savedRevision, setSavedRevision] = useState(0);
  const dirty = revision !== savedRevision;
  const [status, setStatus] = useState<"saved" | "saving" | "failed">("saved");
  const failedRevision = useRef(-1);
  const saving = useRef(false);
  const [knownVersion, setKnownVersion] = useState(version);
  if (version > knownVersion) setKnownVersion(version);
  const markDirty = () => setRevision((current) => current + 1);
  // Sharing switches answer at once and fall back when saving fails.
  const [share, setShare] = useState({ enabled: !!form?.enabled, public: form ? form.internal === 0 : false, anonymous: !!form?.anonymous });
  // Who may share publicly (#819): asked while the survey is not public yet.
  const sharing = usePublicSharing(editable && tab === "share" && !(share.enabled && share.public));
  const toggle = async (key: "enabled" | "public" | "anonymous", on: boolean) => {
    const before = share;
    setShare({ ...share, [key]: on });
    const body = key === "public" ? { internal: !on } : { [key]: on };
    if (!(await act({ action: "form.update", ...body }))) setShare(before);
  };
  // Back to an ordinary form (#1740): only the switch goes off. Questions
  // and answers are the database's own, and the survey's pages, conditions
  // and settings stay stored for "Als Umfrage gestalten".
  const [leaving, setLeaving] = useState(false);
  const toForm = async () => {
    if (!config?.survey) return;
    setLeaving(true);
    const done = await act({ action: "form.update", config: { ...config, survey: { ...config.survey, enabled: false } } });
    setLeaving(false);
    if (done) onForm();
  };
  const items = survey.items;
  const item = items.find((i) => i.id === selected);
  const change = (next: SurveyItem[]) => {
    setSurvey({ ...survey, items: next });
    markDirty();
  };
  const update = (id: string, patch: Partial<Omit<SurveyQuestion, "kind">> & { body?: string }) =>
    change(items.map((i) => (i.id === id ? { ...i, ...patch } : i)));
  const setText = (id: string, patch: Partial<{ title: string; options: string[] }>) => {
    setTexts({ ...texts, [id]: { ...texts[id], ...patch } });
    markDirty();
  };
  const add = (type: SurveyType | "text" | "page") => {
    const at = item ? items.indexOf(item) + 1 : items.length;
    let created: SurveyItem;
    if (type === "text") created = { kind: "text", id: newItemId(), title: "", body: "" };
    else if (type === "page") created = { kind: "page", id: newItemId(), title: "" };
    else {
      const made = newQuestion(type, de);
      created = made.question;
      setTexts((x) => ({ ...x, [made.question.id]: { title: made.title, options: made.options } }));
    }
    change([...items.slice(0, at), created, ...items.slice(at)]);
    setSelected(created.id);
    setPicker(false);
    setAdded(created.id);
  };
  // The caret goes into the text of what was just added.
  const card = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState("");
  useLayoutSync(() => {
    if (!added) return;
    const field = card.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("textarea, input");
    field?.focus();
    field?.select();
  }, [added]);
  const move = (id: string, d: number) => {
    const i = items.findIndex((x) => x.id === id);
    if (i + d < 0 || i + d >= items.length) return;
    const next = [...items];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    change(next);
  };
  // "Rückgängig" writes into this draft: gone with the builder.
  const undoToast = useRef(0);
  const remove = (id: string, name: string) => {
    const at = items.findIndex((x) => x.id === id);
    const q = items[at];
    const fieldsOf = q && isQuestion(q) ? questionFields(q) : [];
    const dropped = new Map(items.flatMap((x) => (x.showIf && fieldsOf.includes(x.showIf.field) ? [[x.id, x.showIf] as const] : [])));
    change(items.filter((x) => x.id !== id).map((x) => (dropped.has(x.id) ? { ...x, showIf: undefined } : x)));
    setSelected(null);
    undoToast.current = showUndo(t(`„${name}“ gelöscht.`, `“${name}” deleted.`), () => {
      setSurvey((now) => ({ ...now, items: [...now.items.slice(0, at), q, ...now.items.slice(at)].map((x) => (dropped.has(x.id) && !x.showIf ? { ...x, showIf: dropped.get(x.id) } : x)) }));
      markDirty();
      setSelected(id);
    });
  };
  // What keeps the draft from being saved (checked here, so typing does not
  // produce error messages from the server), and what a new question that
  // waits outside still needs.
  const draft = useMemo(() => surveyDraft(items, texts), [items, texts]);
  const lacks = (open: { q: SurveyQuestion; gap: QuestionGap }) => {
    const name = texts[open.q.id]?.title.trim();
    if (open.gap === "text") return t("Eine Frage hat noch keinen Text.", "A question has no text yet.");
    if (open.gap === "answers") return t(`„${name}“ braucht mindestens eine Antwort.`, `“${name}” needs at least one answer.`);
    if (open.gap === "emptyAnswer") return t(`„${name}“ hat eine leere Antwort.`, `“${name}” has an empty answer.`);
    if (open.gap === "matrix") return t(`„${name}“: Jede Zeile und Spalte braucht einen Text.`, `“${name}”: every row and column needs a text.`);
    return t(`„${name}“: „Bis“ muss größer sein als „Von“.`, `“${name}”: “To” must be larger than “From”.`);
  };
  const problem = draft.blocked ? lacks(draft.blocked) : followUpValid ? "" : t("Die Weiterleitung braucht eine Adresse mit https://.", "The redirect needs an address starting with https://.");
  const unsaved = (dirty && problem) || (draft.waiting ? lacks(draft.waiting) : "");
  useReportDirty(editable && !!unsaved, onDirty);
  const save = async () => {
    if (saving.current || !editable) return;
    saving.current = true;
    const at = revision;
    setStatus("saving");
    const questions = Object.fromEntries(draft.ready.filter(isQuestion).map((q) => [q.id, texts[q.id]]));
    const response = await act({ action: "survey.save", version: knownVersion, survey: { ...survey, items: draft.ready, redirect: undefined }, questions, form: formTexts });
    const result = savedSurvey.safeParse(response).data;
    saving.current = false;
    if (!result) {
      failedRevision.current = at;
      setStatus("failed");
      return;
    }
    // An immediate close must see the new version, field IDs and saved revision together.
    flushSync(() => {
      // A live refresh may already have delivered this save’s version.
      setKnownVersion((current) => Math.max(current, knownVersion + 1));
      const id = (ref: string) => result.fields[ref] || ref;
      setSurvey((now) => ({
        ...now,
        items: now.items.map(
          (i): SurveyItem =>
            ({
              ...i,
              ...(!!i.showIf && { showIf: { ...i.showIf, field: id(i.showIf.field) } }),
              ...(isQuestion(i) && { field: id(i.field), rows: i.rows.map((r) => ({ ...r, field: id(r.field) })) }),
            }),
        ),
      }));
      setSavedRevision(at);
      setStatus("saved");
    });
  };
  const latestSave = useEffectEvent(save);
  const liveRevisionRef = useLiveRef(revision);
  useSubscription(() => {
    const ready = editable && dirty && status !== "saving" && !problem && failedRevision.current !== revision;
    const timer = ready ? setTimeout(() => {
      if (liveRevisionRef.current === revision) latestSave().catch(console.error);
    }, 900) : undefined;
    return () => {
      clearTimeout(timer);
      if (liveRevisionRef.current === null) dismissToast(undoToast.current);
      // Closing the builder right after typing still saves.
      if (liveRevisionRef.current === null && dirty && !problem) latestSave().catch(console.error);
    };
  }, [revision, liveRevisionRef, dirty, status, problem, editable]);
  // Fields for the preview: saved ones plus drafts of new questions.
  const previewFields: Field[] = (() => {
    const list = [...fields];
    for (const q of items.filter(isQuestion)) {
      const text = texts[q.id];
      const set = (id: string, name: string, options?: string[]) => {
        const at = list.findIndex((f) => f.id === id);
        const f = { id, name, type: "text" as const, options };
        if (at >= 0) list[at] = { ...list[at], name, options: options ?? list[at].options };
        else list.push(f);
      };
      if (q.type === "matrix") q.rows.forEach((r) => set(r.field, `${text?.title} – ${r.label}`, q.columns));
      else set(q.field, text?.title || "", text?.options);
    }
    return list;
  })();
  const previewSurvey = { ...survey, items: draft.ready.map((i) => (isQuestion(i) ? { ...i, title: texts[i.id]?.title || "" } : i)) };
  // A public survey on the address for public pages (#819, modules/publishing/public-pages.ts).
  const link = form?.token ? formLink(form.token, share.public) : "";
  const questionsBefore = (id: string) => items.slice(0, items.findIndex((x) => x.id === id)).filter(isQuestion);
  return (
    <div className="display-grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-b-border">
        <div className="no-select -mb-px flex self-end overflow-x-auto overflow-y-hidden overscroll-x-contain" role="tablist" aria-label={t("Umfrage", "Survey")} onKeyDown={choiceKeys}>
          {(
            [
              ["questions", t("Fragen", "Questions")],
              ["preview", t("Vorschau", "Preview")],
              ["settings", t("Einstellungen", "Settings")],
              ["share", t("Teilen", "Share")],
              ["results", t(`Ergebnisse (${rows.length})`, `Results (${rows.length})`)],
            ] as const
          ).map(([key, label], i, all) => (
            <button key={key} type="button" role="tab" id={`${tabsId}-${key}`} aria-selected={tab === key} aria-controls={`${tabsId}-panel`} tabIndex={tabStop(i, all.findIndex(([x]) => x === tab))} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </div>
        {editable && (
          <SaveStatus
            state={status === "failed" ? "failed" : unsaved ? "paused" : status === "saving" ? "saving" : dirty ? "pending" : "saved"}
            problem={unsaved}
            onRetry={() => {
              failedRevision.current = -1;
              return save();
            }}
          />
        )}
      </div>
      {tab === "questions" && (
        <div className="display-grid h-[min(62vh,38.75rem)] grid-cols-[minmax(14.375rem,18.75rem)_minmax(0,1fr)] items-stretch gap-5 builder-narrow:h-auto builder-narrow:grid-cols-1" {...panel}>
          <nav className="survey-outline flex min-h-0 min-w-0 flex-col gap-2.5 overflow-y-auto overscroll-contain pr-1 builder-narrow:overflow-visible" aria-label={t("Ablauf der Umfrage", "Survey outline")}>
            <ol className="m-0 display-grid list-none gap-0.5 p-0">
              {items.map((i, index) => {
                const Icon = i.kind === "question" ? typeInfo[i.type].icon : i.kind === "text" ? Article : Rows;
                const label = i.kind === "question" ? texts[i.id]?.title : i.kind === "text" ? i.title || t("Textblock", "Text block") : i.title || t("Neue Seite", "New page");
                const number = i.kind === "question" ? items.slice(0, index + 1).filter(isQuestion).length : null;
                const page = i.kind === "page" ? items.slice(0, index + 1).filter((x) => x.kind === "page").length + 1 : null;
                const chosen = selected === i.id && !picker;
                const pageBreak = i.kind === "page";
                const name = label || t("Ohne Text", "No text");
                return (
                  <li
                    key={i.id}
                    className={cn(
                      "flex min-w-0 items-center rounded-[0.5rem] pointer-coarse:flex-wrap",
                      // The shared `.selected` of globals.css (blue-light, blue text) as before.
                      chosen && "selected",
                      pageBreak && "mx-0 mt-1.5 mb-0.5 rounded-none border-t border-t-border [--tw-border-style:dashed] hover-any:rounded-[0.5rem]",
                      chosen ? "rounded-[0.5rem] bg-blue-light" : "hover-any:bg-surface",
                    )}
                  >
                    <button
                      type="button"
                      className={cn(
                        "flex min-w-0 flex-1 items-center justify-start gap-2.5 p-2 text-left text-md-plus pointer-coarse:basis-40 pointer-coarse:min-h-(--control-touch)",
                        pageBreak && "text-xs-plus font-semibold tracking-label text-muted-foreground uppercase",
                        chosen && "text-accent-strong",
                      )}
                      aria-current={selected === i.id && !picker}
                      onClick={() => {
                        setSelected(i.id);
                        setPicker(false);
                      }}
                    >
                      {number !== null ? <span className={cn("display-grid size-5.5 flex-none place-items-center rounded-control text-xs-plus font-semibold tabular-nums", chosen ? "bg-primary text-primary-foreground" : "bg-surface text-secondary-text")}>{number}</span> : <Icon aria-hidden className="w-5.5 flex-none text-muted-foreground" />}
                      <span className="line-clamp-2 min-w-0 flex-1 wrap-anywhere">{page !== null ? `${t(`Seite ${page}`, `Page ${page}`)}${i.title ? ` · ${i.title}` : ""}` : label || <em className="text-muted-foreground">{t("Ohne Text", "No text")}</em>}</span>
                      {i.kind === "question" && i.required && (
                        <span className={cn(REQUIRED, "text-signal")} title={t("Pflichtfrage", "Required")}>
                          *
                        </span>
                      )}
                      {i.showIf && <span className="flex-none rounded-[0.25rem] bg-hover px-1.25 py-0 text-2xs font-semibold text-secondary-text">{t("wenn", "if")}</span>}
                    </button>
                    {editable && (
                      <span className={cn("no-select flex flex-none opacity-0 [transition:opacity_var(--motion-base)] focus-within:opacity-100 hover-none:opacity-100 [li:hover_&]:opacity-100 [&_.icon-button]:size-6.5 pointer-coarse:ml-auto pointer-coarse:[&_.icon-button]:size-(--control-touch)", chosen && "opacity-100")}>
                        <button type="button" className="icon-button" aria-label={t(`${name} nach oben`, `${name} up`)} disabled={index === 0} onClick={() => move(i.id, -1)}>
                          <ArrowUp />
                        </button>
                        <button type="button" className="icon-button" aria-label={t(`${name} nach unten`, `${name} down`)} disabled={index === items.length - 1} onClick={() => move(i.id, 1)}>
                          <ArrowDown />
                        </button>
                        <button type="button" className="icon-button" aria-label={t(`${name} löschen`, `Delete ${name}`)} onClick={() => remove(i.id, name)}>
                          <Trash />
                        </button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
            {editable && (
              <div className="position-sticky bottom-0 mt-auto display-grid gap-1.5 border-t border-t-border bg-background pt-2.5">
                <button
                  type="button"
                  className={cn(ADD, "border border-dashed border-border text-primary", picker ? "border-solid border-primary bg-blue-light hover-any:text-foreground" : "hover-any:bg-surface hover-any:text-foreground")}
                  onClick={() => setPicker(true)}
                  aria-pressed={picker}
                >
                  <Plus aria-hidden /> {t("Frage hinzufügen", "Add question")}
                </button>
                <div className="display-grid grid-cols-2 gap-1">
                  <button type="button" className={cn(ADD, ADD_HOVER)} onClick={() => add("text")}>
                    <Article aria-hidden /> {t("Text", "Text")}
                  </button>
                  <button type="button" className={cn(ADD, ADD_HOVER)} onClick={() => add("page")}>
                    <Rows aria-hidden /> {t("Seitenumbruch", "Page break")}
                  </button>
                </div>
              </div>
            )}
          </nav>
          <div ref={card} className={EDITOR}>
            {picker && editable ? (
              <div className="display-grid gap-4.5">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="m-0 font-display text-[1.5rem] font-display-face">{t("Welche Art von Frage?", "What kind of question?")}</h3>
                  {items.length > 0 && (
                    <button type="button" className="text-button" onClick={() => setPicker(false)}>
                      {t("Abbrechen", "Cancel")}
                    </button>
                  )}
                </div>
                {typeGroups.map((group) => (
                  <section key={group.en} aria-label={translate(de)(group.de, group.en)}>
                    <h4 className="mx-0 mt-0 mb-1.5 text-xs-plus font-semibold tracking-label text-muted-foreground uppercase">{translate(de)(group.de, group.en)}</h4>
                    <div className="display-grid grid-cols-[repeat(auto-fill,minmax(10.625rem,1fr))] gap-1.5" role="group">
                      {group.types.map((type) => {
                        const Icon = typeInfo[type].icon;
                        return (
                          <button
                            key={type}
                            type="button"
                            className="flex items-center justify-start gap-2.5 rounded-md border border-border [background:var(--bg)] px-3 py-2.5 text-left text-md-plus [transition:border-color_var(--motion-base),background_var(--motion-base)] focus-visible:border-primary focus-visible:bg-blue-light hover-any:border-primary hover-any:bg-blue-light"
                            onClick={() => add(type)}
                          >
                            <Icon aria-hidden className="size-4.5 flex-none text-primary" />
                            {translate(de)(typeInfo[type].de, typeInfo[type].en)}
                          </button>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            ) : !item ? (
              <div className="display-grid h-full min-h-50 place-items-center rounded-[0.75rem] border border-dashed border-border text-muted-foreground">
                <p>{items.length ? t("Wähle links eine Frage, um sie zu bearbeiten.", "Choose a question on the left to edit it.") : t("Füge die erste Frage hinzu.", "Add the first question.")}</p>
              </div>
            ) : item.kind === "page" ? (
              <div className="display-grid max-w-180 gap-3.5">
                <p className={EYEBROW}>
                  <Rows aria-hidden className="text-primary" /> {t("Seitenumbruch", "Page break")}
                </p>
                <label>
                  {t("Titel der neuen Seite (optional)", "Title of the new page (optional)")}
                  <input disabled={!editable} value={item.title} maxLength={300} onChange={(e) => update(item.id, { title: e.target.value })} />
                </label>
                <ConditionEditor page condition={item.showIf} before={questionsBefore(item.id)} texts={texts} disabled={!editable} onChange={(c) => update(item.id, { showIf: c })} />
              </div>
            ) : item.kind === "text" ? (
              <div className="display-grid max-w-180 gap-3.5">
                <p className={EYEBROW}>
                  <Article aria-hidden className="text-primary" /> {t("Textblock", "Text block")}
                </p>
                <label>
                  {t("Überschrift", "Heading")}
                  <input disabled={!editable} placeholder={t("Abschnitt", "Section")} value={item.title} maxLength={300} onChange={(e) => update(item.id, { title: e.target.value })} />
                </label>
                <label>
                  {t("Text", "Text")}
                  <textarea disabled={!editable} rows={5} value={item.body} maxLength={5000} onChange={(e) => update(item.id, { body: e.target.value })} />
                </label>
                <ConditionEditor condition={item.showIf} before={questionsBefore(item.id)} texts={texts} disabled={!editable} onChange={(c) => update(item.id, { showIf: c })} />
              </div>
            ) : (
              <div className="display-grid max-w-180 gap-3.5">
                <p className={EYEBROW}>
                  {(() => {
                    const Icon = typeInfo[item.type].icon;
                    return <Icon aria-hidden className="text-primary" />;
                  })()}
                  {t(`Frage ${items.filter(isQuestion).indexOf(item) + 1}`, `Question ${items.filter(isQuestion).indexOf(item) + 1}`)} · {translate(de)(typeInfo[item.type].de, typeInfo[item.type].en)}
                </p>
                <QuestionEditor
                  key={item.id}
                  q={item}
                  text={texts[item.id] || { title: "" }}
                  before={questionsBefore(item.id)}
                  texts={texts}
                  disabled={!editable}
                  onChange={(patch) => update(item.id, patch)}
                  onText={(patch) => setText(item.id, patch)}
                />
              </div>
            )}
          </div>
        </div>
      )}
      {tab === "preview" && (
        <div className="max-w-170" {...panel}>
          <p className="muted">{t("So sieht die Umfrage für Teilnehmende aus. Antworten aus der Vorschau werden nicht gespeichert.", "This is how people see the survey. Answers in the preview are not saved.")}</p>
          <SurveyRunner
            key={JSON.stringify(previewSurvey)}
            survey={previewSurvey}
            fields={previewFields}
            texts={{ ...formTexts, title: formTexts.title || pageTitle }}
            redirect={formTexts.redirectUrl ? { url: formTexts.redirectUrl, delay: formTexts.redirectDelay } : undefined}
            stay={!!config?.portal}
            preview
            onSubmit={async () => {}}
          />
        </div>
      )}
      {tab === "settings" && (
        <div {...panel} className={SETTINGS}>
          <fieldset disabled={!editable}>
            <legend>{t("Titel und Abschluss", "Title and ending")}</legend>
            <label>
              {t("Titel", "Title")}
              <input value={formTexts.title} placeholder={pageTitle} maxLength={200} onChange={(e) => (setFormTexts({ ...formTexts, title: e.target.value }), markDirty())} />
            </label>
            <div className={cn("field-group", TEXT_LABEL)}>
              <span>{t("Einleitung", "Introduction")}</span>
              <FormTextInput
                label={t("Einleitung", "Introduction")}
                value={formTexts.description}
                maxLength={3000}
                onChange={(description) => (setFormTexts((texts) => ({ ...texts, description })), markDirty())}
              />
            </div>
            <label>
              {t("Beschriftung zum Absenden", "Submit button label")}
              <input value={formTexts.submitLabel} maxLength={80} onChange={(e) => (setFormTexts({ ...formTexts, submitLabel: e.target.value }), markDirty())} />
            </label>
            <label>
              {t("Dankeschön-Titel", "Thank-you title")}
              <input value={formTexts.successTitle} maxLength={200} onChange={(e) => (setFormTexts({ ...formTexts, successTitle: e.target.value }), markDirty())} />
            </label>
            <label>
              {t("Dankeschön-Text", "Thank-you text")}
              <textarea rows={2} value={formTexts.successMessage} maxLength={3000} onChange={(e) => (setFormTexts({ ...formTexts, successMessage: e.target.value }), markDirty())} />
            </label>
          </fieldset>
          <FormFollowUpSettings
            value={formTexts}
            members={members}
            anonymous={share.anonymous}
            portal={!!config?.portal}
            disabled={!editable}
            onChange={(patch) => (setFormTexts({ ...formTexts, ...patch }), markDirty())}
          />
          <fieldset disabled={!editable}>
            <legend>{t("Ablauf", "Flow")}</legend>
            <label className="checkbox-label">
              <input type="checkbox" checked={survey.welcome.enabled} onChange={(e) => (setSurvey({ ...survey, welcome: { ...survey.welcome, enabled: e.target.checked } }), markDirty())} />
              {t("Begrüßungsseite zeigen", "Show a welcome page")}
            </label>
            {survey.welcome.enabled && (
              <>
                <input aria-label={t("Titel der Begrüßung", "Welcome title")} placeholder={formTexts.title || pageTitle} value={survey.welcome.title} maxLength={200} onChange={(e) => (setSurvey({ ...survey, welcome: { ...survey.welcome, title: e.target.value } }), markDirty())} />
                <textarea aria-label={t("Text der Begrüßung", "Welcome text")} placeholder={t("Text der Begrüßung", "Welcome text")} rows={2} value={survey.welcome.text} maxLength={3000} onChange={(e) => (setSurvey({ ...survey, welcome: { ...survey.welcome, text: e.target.value } }), markDirty())} />
                <input aria-label={t("Knopf der Begrüßung", "Welcome button")} placeholder={t("Los geht's", "Start||survey")} value={survey.welcome.button} maxLength={60} onChange={(e) => (setSurvey({ ...survey, welcome: { ...survey.welcome, button: e.target.value } }), markDirty())} />
              </>
            )}
            <label className="checkbox-label">
              <input type="checkbox" checked={survey.progress} onChange={(e) => (setSurvey({ ...survey, progress: e.target.checked }), markDirty())} />
              {t("Fortschrittsbalken bei mehreren Seiten", "Progress bar for several pages")}
            </label>
            <label className="checkbox-label">
              <input type="checkbox" checked={survey.onePerPerson} onChange={(e) => (setSurvey({ ...survey, onePerPerson: e.target.checked }), markDirty())} />
              {t("Nur eine Antwort pro Person", "One answer per person")}
            </label>
            <label>
              {t("Schließt am (optional)", "Closes on (optional)")}
              <DatePart
                type="datetime-local"
                value={survey.closesAt ? toLocal(survey.closesAt) : ""}
                onChange={(e) => (setSurvey({ ...survey, closesAt: e.target.value ? new Date(e.target.value).toISOString() : undefined }), markDirty())}
              />
            </label>
            <label>
              {t("Höchstens so viele Antworten (optional)", "At most this many answers (optional)")}
              <NumberInput min={1} max={1_000_000} value={survey.limit} empty live onValue={(limit) => (setSurvey({ ...survey, limit: limit ?? undefined }), markDirty())} />
            </label>
            <span id={accentId}>{t("Farbe", "Colour")}</span>
            <div role="radiogroup" aria-labelledby={accentId} onKeyDown={choiceKeys} data-survey-accents="" className="flex gap-2 pointer-coarse:flex-wrap pointer-coarse:gap-3.5 pointer-coarse:py-1.75">
              {ACCENTS.map(([a, color], i) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={survey.accent === a}
                  tabIndex={tabStop(i, ACCENTS.findIndex(([x]) => x === survey.accent))} aria-label={colorLabel(color, t)} title={colorLabel(color, t)}
                  className={cn("size-7.5 rounded-[50%] border-2 border-background [background:var(--survey)] p-0", survey.accent === a ? "shadow-swatch-on" : "shadow-swatch", SURVEY_ACCENTS[a])}
                  onClick={() => (setSurvey({ ...survey, accent: a }), markDirty())} />
              ))}
            </div>
          </fieldset>
          {editable && config?.survey?.enabled && (
            <fieldset>
              <legend>{t("Zurück zum Formular", "Back to a form")}</legend>
              <p className="muted">
                {t(
                  "Fragen und Antworten bleiben. Bedingungen, Seiten, Begrüßung und Enddatum der Umfrage gelten im Formular nicht; sie sind wieder da, wenn du es erneut als Umfrage gestaltest.",
                  "Questions and answers stay. The survey's conditions, pages, welcome page and closing date do not apply to the form; they are back when you turn it into a survey again.",
                )}
              </p>
              {/* Not while a change is still being saved; one that cannot be saved is left behind. */}
              <button type="button" className="button survey-to-form" disabled={leaving || status === "saving" || (dirty && !problem)} onClick={() => toForm().catch(console.error)}>
                {t("Wieder als Formular", "Turn back into a form")}
              </button>
            </fieldset>
          )}
        </div>
      )}
      {tab === "share" && (
        <div className="display-grid gap-3 [&_label.checkbox-label]:flex" {...panel}>
          {unsaved && <p className="callout-inline">{t(`Noch nicht gespeichert – ${unsaved}`, `Not saved yet – ${unsaved}`)}</p>}
          <label className="checkbox-label">
            <input type="checkbox" disabled={!editable} checked={share.enabled} onChange={(e) => toggle("enabled", e.target.checked)} />
            {t("Umfrage ist geöffnet (Link aktiv)", "Survey is open (link active)")}
          </label>
          <label className="checkbox-label">
            <input type="checkbox" disabled={!editable} checked={share.public} onChange={(e) => toggle("public", e.target.checked)} />
            {t("Öffentlich: jede Person mit dem Link kann teilnehmen", "Public: anyone with the link can take part")}
          </label>
          {editable && !(share.enabled && share.public) && <PublicSharingNote status={sharing} />}
          <label className="checkbox-label">
            <input type="checkbox" disabled={!editable} checked={share.anonymous} onChange={(e) => toggle("anonymous", e.target.checked)} />
            {t("Anonym: ohne Anmeldung und ohne Namen", "Anonymous: without signing in and without names")}
          </label>
          {share.enabled && link ? (
            <div className="copy-field flex gap-fixed-6">
              <input readOnly value={link} aria-label={t("Link zur Umfrage", "Survey link")} onFocus={(e) => e.currentTarget.select()} />
              <CopyButton className="button compact" value={link} />
              <a className="button compact" href={link} target="_blank" rel="noreferrer">
                {t("Öffnen", "Open")}
              </a>
            </div>
          ) : (
            <p className="muted">{t("Öffne die Umfrage, um den Link zu bekommen.", "Open the survey to get the link.")}</p>
          )}
          <p className="muted small">
            {t(
              "Jede Antwort wird ein Eintrag in dieser Datenbank – filtern, sortieren, auswerten, als CSV exportieren und mit Automationen weiterverarbeiten wie jeden anderen Eintrag.",
              "Every answer becomes a record in this database – filter, sort, analyse, export as CSV and process it with automations like any other record.",
            )}
          </p>
        </div>
      )}
      {tab === "results" && (
        <div {...panel}>
          <SurveyResults survey={previewSurvey} fields={fields} rows={rows} />
        </div>
      )}
    </div>
  );
}
// A survey's accents, with the colour whose name they go by.
const ACCENTS = [
  ["blue", "blue"],
  ["violet", "purple"],
  ["green", "green"],
  ["orange", "orange"],
  ["rose", "pink"],
  ["slate", "gray"],
] as const;
// The question types in the picker, grouped like people look for them.
const typeGroups: { de: string; en: string; types: SurveyType[] }[] = [
  { de: "Auswahl", en: "Choice", types: ["single", "multiple", "dropdown", "yesno", "ranking"] },
  { de: "Bewertung", en: "Rating", types: ["rating", "nps", "scale", "slider", "matrix"] },
  { de: "Text und Angaben", en: "Text and details", types: ["short", "long", "number", "email", "phone", "url", "date", "time", "file"] },
];

// The quiet save indicator: a dot and one short word. While typing it does
// not change its text; only a failed save or a draft that cannot be saved
// asks for attention.
function SaveStatus({ state, problem, onRetry }: { state: "saved" | "pending" | "saving" | "paused" | "failed"; problem: string; onRetry: () => void }) {
  const t = useT();
  const calm = state === "saved" || state === "pending" || state === "saving";
  return (
    <div
      className={cn(
        "survey-save-status mb-1 flex max-w-[min(26.25rem,100%)] min-w-0 items-center gap-2 text-sm-plus text-muted-foreground",
        state === "saved" && "is-saved",
        state === "pending" && "is-pending",
        state === "saving" && "is-saving",
        state === "paused" && "is-paused text-secondary-text",
        state === "failed" && "is-failed text-foreground",
      )}
      title={state === "paused" ? problem : calm ? t("Änderungen werden automatisch gespeichert", "Changes are saved automatically") : undefined}>
      <span
        className={cn(
          "size-1.75 flex-none rounded-[50%] bg-muted-foreground opacity-55 [transition:background_var(--motion-slow),opacity_var(--motion-slow),box-shadow_var(--motion-slow)]",
          state === "pending" && "bg-transparent shadow-inset-muted",
          state === "saving" && "animate-save-pulse bg-primary opacity-100 motion-reduce:animate-none",
          (state === "paused" || state === "failed") && "bg-signal opacity-100",
        )}
        aria-hidden
      />
      <span role="status" className="truncate">{calm ? t("Automatisch gespeichert", "Saved automatically") : state === "paused" ? t(`Entwurf – ${problem}`, `Draft – ${problem}`) : t("Nicht gespeichert", "Not saved")}</span>
      {state === "failed" && (
        <button type="button" className="text-button text-sm-plus" onClick={onRetry}>
          {t("Erneut versuchen", "Try again")}
        </button>
      )}
    </div>
  );
}

const toLocal = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
