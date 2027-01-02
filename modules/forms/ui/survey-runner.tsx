"use client";
import { isCellNumber, isCellText } from "@/modules/database-model/empty-value";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { errorMessage } from "@/modules/platform/error-message";
import { useMemo, useRef, useState, type CSSProperties } from "react";
import { useHydrated } from "@tanstack/react-router";
import { ArrowDown, ArrowRight, ArrowUp, Star } from "@phosphor-icons/react";
import { useT, useLocale } from "@/modules/i18n/ui/i18n";
import { Select } from "@/modules/ui/ui/select";
import { choiceKeys, tabStop } from "@/modules/ui/ui/choice-keys";
import { useAfterMove } from "@/modules/ui/ui/focus-after";
import { describedBy, FormFiles, QuestionLegend } from "./form-questions";
import { NumberTextInput } from "@/modules/database-model/ui/number-text-input";
import { FormText } from "@/modules/ui/ui/inline-text";
import { FlowNav, FlowProgress, FormThanks, useFocusFirstError, usePageFlow, PageHeading, usePageHeading } from "./form-flow";
import type { Draft } from "./form-draft";
import { isQuestion, questionFields, range, surveyLogic, surveyPages, validateSurvey, type Survey, type SurveyItem, type SurveyQuestion } from "@/modules/database-model/survey";
import { surveyRequired } from "@/modules/database-model/form-settings";
import type { Field, Row } from "@/modules/shared/types";
import { cn } from "@/modules/ui/cn";
import { SURVEY_ACCENTS } from "./survey-accents";
import {
  CHOICE,
  CHOICE_ACTIVE,
  CHOICE_BOX,
  CHOICE_LABEL,
  CHOICES,
  DROPDOWN,
  FIELD_WIDTH,
  FORM_HEADING,
  FORM_TITLE,
  PRIMARY,
  QUESTION,
  QUESTION_DESCRIPTION,
  SCALE_LABELS,
  SURVEY_TEXT,
  SURVEY_TEXT_BODY,
  WELCOME,
  WELCOME_TITLE,
} from "./survey-parts";

// The "Other" field inside a choice.
const OTHER = "min-w-0 flex-1";
// A star of a rating (filled ones gold).
const STAR = "display-grid h-11 w-11 place-items-center rounded-control p-0 text-[1.75rem] text-muted-foreground focus-visible:outline-2 focus-visible:outline-survey";
// A number of a scale or NPS.
const SCALE_BUTTON = "h-11 min-w-0 rounded-control border border-border p-0 tabular-nums";
// A row of a ranking: its place, the item, up and down.
const RANK_ROW = "display-grid grid-cols-[1.75rem_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-control border border-border py-1.5 pr-2 pl-2.5";
// The matrix's cells; on a narrow screen each row is a stack and each answer names its column.
// A row of the matrix: a list item of its own on a narrow screen.
const MATRIX_ROW = "survey-narrow:display-grid survey-narrow:gap-0.5 survey-narrow:border-b survey-narrow:border-b-border survey-narrow:py-2";
const MATRIX_CELL = "border-b border-b-border px-1.5 py-2 text-center survey-narrow:border-0 survey-narrow:border-none survey-narrow:border-current survey-narrow:px-0 survey-narrow:py-0.5";
const MATRIX_HEAD = cn(MATRIX_CELL, "text-sm font-semibold text-secondary-text");
const MATRIX_ANSWER = cn(MATRIX_CELL, "survey-narrow:flex survey-narrow:items-center survey-narrow:gap-2 survey-narrow:text-left survey-narrow:after:order-2 survey-narrow:after:content-[attr(data-label)]");

type Texts = { title: string; description: string; submitLabel: string; successTitle: string; successMessage: string };

// Shuffles once per visit (options of questions with "random order").
function shuffled<T>(list: T[], seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    const j = Math.abs(h) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// A survey for the person answering it: welcome screen, pages with a
// progress bar, all question types, conditions, thank-you screen.
export function SurveyRunner({
  survey: given,
  fields,
  texts,
  onSubmit,
  after,
  preview = false,
  titled = false,
  redirect,
  stay = !!after,
  initial = null,
  draft,
}: {
  survey: Survey;
  fields: Field[];
  texts: Texts;
  // Throws with a message when the answer could not be saved.
  onSubmit: (values: Row["cells"]) => Promise<void>;
  // Shown on the thank-you screen (e.g. the link of a customer portal).
  after?: React.ReactNode;
  preview?: boolean;
  // The page's own heading (h1) is the survey's title: on the public page,
  // where the welcome screen otherwise leaves it without one (#716).
  titled?: boolean;
  // Where the thank-you screen leads (https only, {Question} placeholders).
  redirect?: { url: string; delay: number };
  // Not by itself: the link of the customer portal is on that screen.
  stay?: boolean;
  // Save and continue later.
  initial?: Draft;
  draft?: { status: string; save: (values: Row["cells"], page: number) => Promise<void> };
}) {
  const t = useT();
  const locale = useLocale();
  const hydrated = useHydrated();
  const [started, setStarted] = useState(!given.welcome.enabled || !!initial);
  const [values, setValues] = useState<Row["cells"]>(initial?.cells || {});
  // Properties required under conditions (#1953): as the answers so far have it.
  const survey = useMemo(() => surveyRequired(given, fields, values), [given, fields, values]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Row["cells"] | null>(null);
  const [error, setError] = useState("");
  // Keep the same option order through hydration, then shuffle once before editing.
  const seed = hydrated ? Math.random().toString(36) : "";
  const { root: invalidRoot, failed: markInvalid } = useFocusFirstError();
  // After the welcome screen the survey's title heads the questions and
  // takes the focus (#716), so the move to the first page is announced.
  const [welcomed, setWelcomed] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutSync(() => {
    if (welcomed) heading.current?.focus();
  }, [welcomed]);
  const logic = surveyLogic(survey, values);
  const pages = surveyPages(survey, values);
  const { at, last, progress, go } = usePageFlow(pages, initial?.page);
  const current = pages[at];
  const pageHeading = usePageHeading(current?.key ?? "");
  const set = (field: string, value: Row["cells"][string]) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: "" }));
  };
  // Checks the current page only (the server checks everything); the whole
  // survey is checked so conditions see the answers of earlier pages.
  const check = () => {
    const result = validateSurvey(survey, fields, values, locale);
    const here = new Set((current?.items || []).filter(isQuestion).flatMap(questionFields));
    // Files are held as File objects until sending.
    for (const item of current?.items || []) {
      if (!isQuestion(item) || item.type !== "file" || !item.required) continue;
      const files = values[item.field];
      if (!Array.isArray(files) || !files.length) result.errors[item.field] = t("Bitte eine Datei wählen.", "Please choose a file.");
    }
    const mine = Object.fromEntries(Object.entries(result.errors).filter(([key]) => here.has(key)));
    setErrors(mine);
    if (Object.keys(mine).length) markInvalid();
    return !Object.keys(mine).length;
  };
  const next = async () => {
    if (!check()) return;
    if (!last) return go(at + 1);
    setBusy(true);
    setError("");
    try {
      const answers = Object.fromEntries(Object.entries(values).filter(([k]) => !logic.hiddenFields.has(k)));
      await onSubmit(answers);
      setDone(answers);
    } catch (e) {
      setError(errorMessage(e) ?? "");
    }
    setBusy(false);
  };
  return (
    <div className={cn("display-grid gap-4.5", SURVEY_ACCENTS[survey.accent])}>
      {!started ? (
        <div className={WELCOME}>
          {titled ? <h1 className={WELCOME_TITLE}>{survey.welcome.title || texts.title}</h1> : <h2 className={WELCOME_TITLE}>{survey.welcome.title || texts.title}</h2>}
          {(survey.welcome.text || texts.description) && <p className="form-description">{survey.welcome.text || <FormText value={texts.description} />}</p>}
          <button
            type="button"
            disabled={!hydrated}
            className={cn("button primary", PRIMARY)}
            onClick={() => {
              setStarted(true);
              setWelcomed(true);
            }}
          >
            {hydrated ? survey.welcome.button || t("Los geht's", "Start||survey") : t("Wird geladen …", "Loading …")} <ArrowRight />
          </button>
        </div>
      ) : done ? (
        <FormThanks survey title={texts.successTitle} message={texts.successMessage} fields={fields} values={done} redirect={redirect} stay={stay} preview={preview}>
          {after}
        </FormThanks>
      ) : (
        <>
          {survey.welcome.enabled && (
            <SurveyTitle level={titled ? "h1" : "h2"} ref={heading}>
              {texts.title}
            </SurveyTitle>
          )}
          {survey.progress && pages.length > 1 && <FlowProgress progress={progress} />}
          <PageHeading ref={pageHeading} title={current?.title} at={at} count={pages.length} />
          <form
            className="display-grid gap-5.5"
            ref={invalidRoot}
            aria-busy={!hydrated || busy}
            method="post"
            action="/api/auth/no-script"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!hydrated || busy) return;
              return next();
            }}
          >
            {(current?.items || []).map((item) => (
              <Item key={item.id} own={titled} item={item} fields={fields} values={values} errors={errors} seed={seed} disabled={!hydrated || busy} onChange={set} />
            ))}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <FlowNav
              at={at}
              pageCount={pages.length}
              last={last}
              busy={busy}
              disabled={!hydrated}
              submitLabel={texts.submitLabel}
              primaryClassName={PRIMARY}
              onBack={() => go(at - 1)}
              draft={preview ? undefined : draft}
              onSaveDraft={() => draft?.save(values, at).catch(() => console.error("The form draft could not be saved"))}
            />
          </form>
        </>
      )}
    </div>
  );
}

// The survey's title above the questions once the welcome screen is done.
function SurveyTitle({ level, ref, children }: { level: "h1" | "h2"; ref: React.Ref<HTMLHeadingElement>; children: React.ReactNode }) {
  const Heading = level;
  return (
    <div className={FORM_HEADING}>
      <Heading ref={ref} tabIndex={-1} className={cn(level === "h1" && FORM_TITLE, "focus:[outline:none]")}>
        {children}
      </Heading>
    </div>
  );
}

function Item({
  item,
  fields,
  values,
  errors,
  seed,
  disabled,
  own,
  onChange,
}: {
  // The public page: visitors answer about themselves.
  own: boolean;
  item: SurveyItem;
  fields: Field[];
  values: Row["cells"];
  errors: Record<string, string>;
  seed: string;
  disabled: boolean;
  onChange: (field: string, value: Row["cells"][string]) => void;
}) {
  if (item.kind === "text")
    return (
      <div>
        {item.title && <h3 className={SURVEY_TEXT}>{item.title}</h3>}
        {item.body && <p className={SURVEY_TEXT_BODY}>{item.body}</p>}
      </div>
    );
  if (item.kind !== "question") return null;
  const field = fields.find((f) => f.id === item.field);
  const title = item.title || field?.name || "";
  const errorIds = item.type === "matrix" ? item.rows.map((r) => r.field) : [item.field];
  const message = errorIds.map((id) => errors[id]).find(Boolean);
  const id = `q-${item.id}`;
  const limits = item.type === "multiple" && !!(item.minChoices || item.maxChoices);
  const described = describedBy(item.description && `${id}-text`, limits && `${id}-limits`, message && `${id}-error`);
  return (
    <fieldset className={QUESTION} aria-describedby={described} aria-invalid={!!message}>
      <QuestionLegend title={title} required={!!item.required} />
      {item.description && <p className={QUESTION_DESCRIPTION} id={`${id}-text`}><FormText value={item.description} /></p>}
      <Answer q={item} field={field} values={values} seed={seed} disabled={disabled} own={own} onChange={onChange} label={title} describedBy={described} limitsId={`${id}-limits`} />
      {message && (
        <p className="error field-error" id={`${id}-error`} role="alert">
          {message}
        </p>
      )}
    </fieldset>
  );
}

function Answer({
  q,
  field,
  values,
  seed,
  disabled,
  own,
  label,
  describedBy: described,
  limitsId,
  onChange,
}: {
  own: boolean;
  describedBy?: string;
  limitsId: string;
  q: SurveyQuestion;
  field?: Field;
  values: Row["cells"];
  seed: string;
  disabled: boolean;
  label: string;
  onChange: (field: string, value: Row["cells"][string]) => void;
}) {
  const t = useT();
  const moved = useAfterMove();
  const value = values[q.field];
  const set = (v: Row["cells"][string]) => onChange(q.field, v);
  const options = q.randomize ? shuffled(field?.options || [], `${seed}${q.id}`) : field?.options || [];
  const otherValue = isCellText(value) && value && !options.includes(value) ? value : "";
  const [otherOn, setOtherOn] = useState(!!otherValue);
  const r = range(q);
  switch (q.type) {
    case "long":
      return <textarea className={FIELD_WIDTH} aria-label={label} aria-describedby={described} rows={5} maxLength={10000} placeholder={q.placeholder} disabled={disabled} value={isCellText(value) ? value : ""} onChange={(e) => set(e.target.value)} />;
    case "short":
    case "email":
    case "phone":
    case "url":
    case "date":
    case "time":
      return (
        <input
          className={FIELD_WIDTH}
          aria-label={label}
          aria-describedby={described}
          autoComplete={!own ? undefined : q.type === "email" ? "email" : q.type === "phone" ? "tel" : undefined}
          type={{ short: "text", email: "email", phone: "tel", url: "url", date: "date", time: "time" }[q.type]}
          placeholder={q.placeholder || (q.type === "url" ? "https://" : "")}
          disabled={disabled}
          value={value === undefined || value === null ? "" : String(value)}
          onChange={(e) => set(e.target.value)}
        />
      );
    // Typed as text, as in the app: a number field dropped or misread
    // "1.234,56" without a word (modules/database-model/number-input.ts).
    case "number":
      return <NumberTextInput className={FIELD_WIDTH} aria-label={label} aria-describedby={described} placeholder={q.placeholder || undefined} disabled={disabled} value={value} onValue={set} onUnreadable={set} />;
    case "single":
    case "yesno":
      return (
        <div className={cn(CHOICES, q.type === "yesno" && "grid-cols-[repeat(2,minmax(0,10rem))]")} role="radiogroup" aria-label={label}>
          {options.map((o) => (
            <label key={o} className={cn(CHOICE, value === o && CHOICE_ACTIVE)}>
              <input className={CHOICE_BOX} type="radio" name={q.id} disabled={disabled} checked={value === o && !otherOn} onChange={() => (setOtherOn(false), set(o))} />
              <span className={CHOICE_LABEL}>{o}</span>
            </label>
          ))}
          {q.other && q.type === "single" && (
            <label className={cn(CHOICE, otherOn && CHOICE_ACTIVE)}>
              <input className={CHOICE_BOX} type="radio" name={q.id} disabled={disabled} checked={otherOn} onChange={() => (setOtherOn(true), set(otherValue))} />
              <span className={CHOICE_LABEL}>{t("Andere:", "Other:")}</span>
              <input className={OTHER} aria-label={t(`${label}: andere Antwort`, `${label}: other answer`)} maxLength={300} disabled={disabled || !otherOn} value={otherValue} onChange={(e) => set(e.target.value)} />
            </label>
          )}
        </div>
      );
    case "dropdown":
      return (
        <div className="display-grid gap-1.5">
          <Select className={DROPDOWN} aria-label={label} aria-describedby={described} disabled={disabled} value={otherOn ? "@other" : isCellText(value) ? value : ""} onChange={(e) => (e.target.value === "@other" ? (setOtherOn(true), set("")) : (setOtherOn(false), set(e.target.value)))}>
            <option value="">{t("Bitte wählen …", "Please choose …")}</option>
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
            {q.other && <option value="@other">{t("Andere …", "Other …")}</option>}
          </Select>
          {otherOn && <input className={DROPDOWN} aria-label={t(`${label}: andere Antwort`, `${label}: other answer`)} maxLength={300} disabled={disabled} value={otherValue} onChange={(e) => set(e.target.value)} />}
        </div>
      );
    case "multiple": {
      const list: string[] = Array.isArray(value) ? value : [];
      const extra = list.find((v) => !options.includes(v)) ?? (otherOn ? "" : undefined);
      const toggle = (o: string, on: boolean) => set(on ? [...list.filter((v) => options.includes(v) || v !== o), o] : list.filter((v) => v !== o));
      return (
        <div className={CHOICES} role="group" aria-label={label}>
          {options.map((o) => (
            <label key={o} className={cn(CHOICE, list.includes(o) && CHOICE_ACTIVE)}>
              <input className={CHOICE_BOX} type="checkbox" disabled={disabled} checked={list.includes(o)} onChange={(e) => toggle(o, e.target.checked)} />
              <span className={CHOICE_LABEL}>{o}</span>
            </label>
          ))}
          {q.other && (
            <label className={cn(CHOICE, otherOn && CHOICE_ACTIVE)}>
              <input
                className={CHOICE_BOX}
                type="checkbox"
                disabled={disabled}
                checked={otherOn}
                onChange={(e) => {
                  setOtherOn(e.target.checked);
                  if (!e.target.checked) set(list.filter((v) => options.includes(v)));
                }}
              />
              <span className={CHOICE_LABEL}>{t("Andere:", "Other:")}</span>
              <input
                className={OTHER}
                aria-label={t(`${label}: andere Antwort`, `${label}: other answer`)}
                maxLength={300}
                disabled={disabled || !otherOn}
                value={extra ?? ""}
                onChange={(e) => set([...list.filter((v) => options.includes(v)), ...(e.target.value ? [e.target.value] : [])])}
              />
            </label>
          )}
          {(q.minChoices || q.maxChoices) && (
            <small className="muted" id={limitsId}>
              {q.minChoices && q.maxChoices
                ? t(`${q.minChoices} bis ${q.maxChoices} auswählen`, `Choose ${q.minChoices} to ${q.maxChoices}`)
                : q.maxChoices
                  ? t(`Höchstens ${q.maxChoices} auswählen`, `Choose at most ${q.maxChoices}`)
                  : t(`Mindestens ${q.minChoices} auswählen`, `Choose at least ${q.minChoices}`)}
            </small>
          )}
        </div>
      );
    }
    case "rating":
      return (
        <div className="flex gap-1" role="radiogroup" aria-label={label} onKeyDown={choiceKeys}>
          {Array.from({ length: r.max! }, (_, i) => i + 1).map((n, i, all) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={value === n}
              tabIndex={tabStop(i, all.findIndex((n) => n === value))}
              aria-label={t(`${n} von ${r.max} Sternen`, `${n} of ${r.max} stars`)}
              className={cn(STAR, isCellNumber(value) && n <= value && "text-star")}
              disabled={disabled}
              onClick={() => set(value === n ? null : n)}
            >
              <Star weight={isCellNumber(value) && n <= value ? "fill" : "regular"} />
            </button>
          ))}
        </div>
      );
    case "nps":
    case "scale": {
      const numbers = Array.from({ length: r.max! - r.min! + 1 }, (_, i) => r.min! + i);
      const count = numbers.length;
      const columns: CSSProperties & { "--scale-columns": string; "--scale-touch-columns": string } = {
        "--scale-columns": `repeat(${count}, minmax(0, 1fr))`,
        "--scale-touch-columns": `repeat(${count > 7 ? Math.ceil(count / 2) : count}, minmax(0, 1fr))`,
      };
      return (
        <div className="max-w-155">
          <div
            className="display-grid gap-1 grid-cols-(--scale-columns) pointer-coarse:at-sheet:grid-cols-(--scale-touch-columns)"
            data-survey-scale={q.type}
            role="radiogroup"
            aria-label={label}
            style={columns} onKeyDown={choiceKeys}
          >
            {numbers.map((n, i) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={value === n}
                tabIndex={tabStop(i, numbers.findIndex((n) => n === value))}
                aria-label={`${label}: ${n}`}
                data-band={q.type === "nps" ? (n <= 6 ? "low" : n <= 8 ? "mid" : "high") : undefined}
                className={cn(SCALE_BUTTON, value === n && "border-survey [background:var(--survey)] text-background")}
                disabled={disabled}
                onClick={() => set(value === n ? null : n)}
              >
                {n}
              </button>
            ))}
          </div>
          {(q.minLabel || q.maxLabel) && (
            <div className={SCALE_LABELS}>
              <span>{q.minLabel}</span>
              <span>{q.maxLabel}</span>
            </div>
          )}
        </div>
      );
    }
    case "slider": {
      const current = isCellNumber(value) ? value : null;
      return (
        <div className="display-grid max-w-130 grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-3 gap-y-1">
          <input
            className="accent-survey data-empty:opacity-45"
            type="range"
            aria-label={label}
            aria-describedby={described}
            // Not answered yet: the thumb in the middle is paler, and a click
            // on it, Enter or Space takes the value it stands on (a range
            // input reports only changes).
            aria-valuetext={current === null ? t("noch keine Antwort", "no answer yet") : undefined}
            data-empty={current === null || undefined}
            onClick={(e) => current === null && set(Number(e.currentTarget.value))}
            onKeyDown={(e) => {
              if (current !== null || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              set(Number(e.currentTarget.value));
            }}
            min={r.min}
            max={r.max}
            step={r.step}
            disabled={disabled}
            value={current ?? ((r.min ?? 0) + (r.max ?? 100)) / 2}
            onChange={(e) => set(Number(e.target.value))}
          />
          <output className="text-right font-semibold tabular-nums">{current ?? "–"}</output>
          {(q.minLabel || q.maxLabel) && (
            <div className={cn(SCALE_LABELS, "col-span-full")}>
              <span>{q.minLabel || r.min}</span>
              <span>{q.maxLabel || r.max}</span>
            </div>
          )}
        </div>
      );
    }
    case "ranking": {
      const order: string[] = Array.isArray(value) && value.length === options.length ? value : options;
      const move = (i: number, d: -1 | 1, pressed: Element) => {
        const next = [...order];
        [next[i], next[i + d]] = [next[i + d], next[i]];
        set(next);
        moved(pressed, order[i], i + d, order.length);
      };
      return (
        <ol className="m-0 display-grid max-w-130 list-none gap-1 p-0" aria-label={label}>
          {order.map((o, i) => (
            <li key={o} className={RANK_ROW}>
              <span className="survey-rank display-grid size-6 place-items-center rounded-[50%] bg-survey-soft text-sm font-bold text-survey">{i + 1}</span>
              <span>{o}</span>
              <button type="button" className="icon-button" aria-label={t(`${o} nach oben`, `${o} up`)} disabled={disabled || i === 0} onClick={(e) => move(i, -1, e.currentTarget)}>
                <ArrowUp />
              </button>
              <button type="button" className="icon-button" aria-label={t(`${o} nach unten`, `${o} down`)} disabled={disabled || i === order.length - 1} onClick={(e) => move(i, 1, e.currentTarget)}>
                <ArrowDown />
              </button>
            </li>
          ))}
          {!Array.isArray(value) && (
            <li className={cn(RANK_ROW, "block border-none border-current p-0")}>
              <button type="button" className="text-button" disabled={disabled} onClick={() => set(order)}>
                {t("Reihenfolge so übernehmen", "Keep this order")}
              </button>
            </li>
          )}
        </ol>
      );
    }
    case "matrix":
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-md-plus">
            <thead className="survey-narrow:hidden">
              <tr className={MATRIX_ROW}>
                <th scope="col" className={MATRIX_HEAD}>
                  <span className="sr-only">{t("Zeile", "Row")}</span>
                </th>
                {q.columns.map((c) => (
                  <th scope="col" key={c} className={MATRIX_HEAD}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {q.rows.map((row) => (
                <tr key={row.field} className={MATRIX_ROW} role="radiogroup" aria-label={row.label}>
                  <th scope="row" className={cn(MATRIX_CELL, "text-left font-medium")}>{row.label}</th>
                  {q.columns.map((c) => (
                    <td key={c} data-label={c} className={MATRIX_ANSWER}>
                      <input className="size-5 accent-survey" type="radio" name={`${q.id}-${row.field}`} aria-label={`${row.label}: ${c}`} disabled={disabled} checked={values[row.field] === c} onChange={() => onChange(row.field, c)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "file":
      return <FormFiles name={label} value={value} disabled={disabled} onChange={(files) => set(files)} />;
  }
}
