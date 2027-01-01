"use client";
// "+ Eigenschaft" in quick capture (#1936), as in the desktop app's capture
// window (#821): any property of the target database the person may set, one
// line each under the text. The instance says which (GET
// /api/capture/fields) and finds a relation's records (GET
// /api/capture/records); the values travel with capture.record as `fields`
// and are checked again there with the person's rights (modules/capture/capture-fields.ts).
// Above them the record template (#1937), when the database has any: its
// default is preselected, what is set here goes over the template's values.
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLayoutSync } from "@/modules/ui/ui/effects";
import { useCallback, useId, useRef, useState, type KeyboardEvent } from "react";
import * as Dropdown from "@/modules/ui/ui/dropdown-menu";
import { MagnifyingGlass, Plus, X } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { api, friendlyError } from "@/modules/ui/ui/ui";
import DateInput from "@/modules/ui/ui/date-input";
import { MenuContent } from "@/modules/ui/ui/menu-sheet";
import { isCellText } from "@/modules/database-model/empty-value";
import { NumberTextInput } from "@/modules/database-model/ui/number-text-input";
import { Select } from "@/modules/ui/ui/select";
import type { CaptureField, CaptureProperty, CapturePropertyValue, CaptureTemplate } from "@/modules/capture/capture-property-values";

type Named = { id: string; title: string };
type Template = { id: string; name: string; default: boolean };
const list = (value: CapturePropertyValue) => (Array.isArray(value) ? value : isCellText(value) && value ? [value] : []);

export function CaptureProperties({
  database,
  properties,
  onChange,
  template,
  onTemplate,
}: {
  database: string;
  properties: CaptureProperty[];
  onChange: (next: CaptureProperty[]) => void;
  template: CaptureTemplate;
  onTemplate: (next: CaptureTemplate) => void;
}) {
  const t = useT();
  // The answer and the database it is for: another one's is never offered.
  const [found, setFound] = useState<{ database: string; fields: CaptureField[]; members: Named[]; templates: Template[] } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const rows = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const load = useCallback(async (signal: AbortSignal) => {
    if (!database) return null;
    const answer = await api<{ fields: CaptureField[]; members: { id: string; name: string }[]; templates: Template[] }>(
      `/api/capture/fields?${new URLSearchParams({ target: database })}`, undefined, {}, signal,
    );
    return { database, fields: answer.fields, members: answer.members.map((m) => ({ id: m.id, title: m.name })), templates: answer.templates };
  }, [database]);
  useAbortableTask(load, {
    onStart: () => setFound(null),
    onSuccess: setFound,
    onError: () => setFound(null),
  });
  // A new line takes the focus once the menu has given it back.
  const focusAdded = () => {
    const line = [...(rows.current?.children ?? [])].find((el) => el.getAttribute("data-field") === added);
    (line?.querySelector<HTMLElement>("[data-capture-value] :is(input, select, button)") ?? addButton.current)?.focus();
    setAdded(null);
  };
  const shown = found?.database === database ? found : null;
  const free = shown?.fields.filter((f) => !properties.some((p) => p.field.id === f.id)) ?? [];
  const set = (id: string, patch: Partial<CaptureProperty>) => onChange(properties.map((p) => (p.field.id === id ? { ...p, ...patch } : p)));
  if (!shown?.fields.length && !shown?.templates.length) return null;
  const standard = shown.templates.find((x) => x.default)?.id;
  return (
    <div className="mb-4.5 display-grid min-w-0 gap-2">
      {shown.templates.length > 0 && (
        <label className="mb-0">
          {t("Vorlage", "Template")}
          <Select
            value={template === undefined ? (standard ?? "") : (template ?? "")}
            onChange={(e) => {
              const next = e.target.value;
              onTemplate(next === (standard ?? "") ? undefined : next || null);
            }}
          >
            <option value="">{t("Ohne Vorlage", "No template")}</option>
            {shown.templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      {properties.length > 0 && (
        <div className="display-grid min-w-0 gap-2" ref={rows}>
          {properties.map((property) => (
            <div key={property.field.id} className="display-grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 max-sm:grid-cols-[minmax(0,1fr)_2.75rem]" role="group" aria-label={property.field.name} data-field={property.field.id}>
              <span className="truncate pt-2 text-md text-secondary-text max-sm:col-start-1 max-sm:self-center max-sm:pt-0" title={property.field.name}>
                {property.field.name}
              </span>
              <div data-capture-value className="display-grid min-w-0 gap-1.5 max-sm:col-span-full max-sm:row-start-2">
                <PropertyValue database={database} property={property} members={shown.members} onChange={(patch) => set(property.field.id, patch)} />
              </div>
              <button
                type="button"
                className="icon-button mt-1 max-sm:col-start-2 max-sm:row-start-1 max-sm:mt-0 max-sm:size-11"
                aria-label={t(`${property.field.name} entfernen`, `Remove ${property.field.name}`)}
                title={t(`${property.field.name} entfernen`, `Remove ${property.field.name}`)}
                onClick={() => {
                  onChange(properties.filter((p) => p !== property));
                  requestAnimationFrame(() => addButton.current?.focus());
                }}
              >
                <X size={16} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      )}
      {free.length > 0 && (
        <Dropdown.Root modal={false}>
          <Dropdown.Trigger asChild>
            <button ref={addButton} type="button" className="inline-flex items-center justify-self-start gap-1.5 py-1.25 text-md text-secondary-text max-sm:min-h-11">
              <Plus size={14} aria-hidden /> {t("Eigenschaft", "Property")}
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <MenuContent
              className="dropdown"
              align="start"
              sideOffset={4}
              collisionPadding={8}
              onCloseAutoFocus={(e) => {
                if (!added) return;
                e.preventDefault();
                focusAdded();
              }}
            >
              {free.map((field) => (
                <Dropdown.Item
                  key={field.id}
                  className="dropdown-item"
                  onSelect={() => {
                    setAdded(field.id);
                    onChange([...properties, { field, value: field.type === "checkbox" ? true : field.multiple || field.type === "multiselect" ? [] : "" }]);
                  }}
                >
                  {field.name}
                </Dropdown.Item>
              ))}
            </MenuContent>
          </Dropdown.Portal>
        </Dropdown.Root>
      )}
    </div>
  );
}

function PropertyValue({ database, property, members, onChange }: { database: string; property: CaptureProperty; members: Named[]; onChange: (patch: Partial<CaptureProperty>) => void }) {
  const t = useT();
  const { field, value } = property;
  if (field.type === "checkbox") return <input type="checkbox" className="mt-2.5 justify-self-start max-sm:mt-0" aria-label={field.name} checked={value === true} onChange={(e) => onChange({ value: e.target.checked })} />;
  if (field.type === "date") return <DateInput name={field.name} value={value} commit="change" allowTime={!field.noTime} onChange={(next) => onChange({ value: next })} />;
  if (field.type === "relation") return <RelationValue database={database} property={property} onChange={onChange} />;
  if (field.type === "select" || field.type === "multiselect" || field.type === "person") {
    const choices: Named[] = field.type === "person" ? members : (field.options ?? []).map((option) => ({ id: option, title: option }));
    if (field.type === "multiselect" || field.multiple) {
      const chosen = list(value);
      return (
        <>
          <Chosen items={chosen.map((id) => ({ id, title: choices.find((c) => c.id === id)?.title ?? id }))} onRemove={(id) => onChange({ value: chosen.filter((x) => x !== id) })} />
          {choices.length > chosen.length && (
            <Select aria-label={field.name} value="" onChange={(e) => e.target.value && onChange({ value: [...chosen, e.target.value] })}>
              <option value="">{t("Auswählen …", "Choose …")}</option>
              {choices
                .filter((c) => !chosen.includes(c.id))
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
            </Select>
          )}
        </>
      );
    }
    return (
      <Select aria-label={field.name} value={String(value)} onChange={(e) => onChange({ value: e.target.value })}>
        <option value="">{t("Auswählen …", "Choose …")}</option>
        {choices.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title}
          </option>
        ))}
      </Select>
    );
  }
  if (field.type === "number")
    return (
      <NumberTextInput
        aria-label={field.name}
        maxLength={40}
        placeholder={field.unit}
        value={value}
        onValue={(number) => onChange({ value: number ?? "" })}
        onUnreadable={(text) => onChange({ value: text })}
      />
    );
  const type = field.type === "email" ? "email" : field.type === "phone" ? "tel" : "text";
  return (
    <input
      // Text for links: an address without https:// can be typed.
      type={type}
      inputMode={field.type === "url" ? "url" : undefined}
      aria-label={field.name}
      maxLength={2000}
      value={String(value)}
      onChange={(e) => onChange({ value: e.target.value })}
    />
  );
}

function Chosen({ items, onRemove }: { items: Named[]; onRemove: (id: string) => void }) {
  const t = useT();
  if (!items.length) return null;
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
      {items.map((item) => (
        <li key={item.id} className="inline-flex min-h-7.5 max-w-full items-center gap-0.5 rounded-control bg-blue-light pr-1 pl-3 text-md font-medium text-primary">
          <span className="truncate">{item.title}</span>
          <button type="button" className="inline-flex size-6 flex-none items-center justify-center rounded-control border-0 bg-transparent p-0 text-inherit hover:bg-hover" aria-label={t(`${item.title} entfernen`, `Remove ${item.title}`)} onClick={() => onRemove(item.id)}>
            <X size={12} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

const DELAY = 200;
// Records of the linked database by title; without words the most recently
// changed. The list shows while the field has the focus.
function RelationValue({ database, property, onChange }: { database: string; property: CaptureProperty; onChange: (patch: Partial<CaptureProperty>) => void }) {
  const t = useT();
  const id = useId();
  const { field, value, titles } = property;
  const chosen = list(value);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [found, setFound] = useState<{ query: string; records: Named[]; error?: string } | null>(null);
  const options = useRef<HTMLDivElement>(null);
  const asked = query.trim();
  const load = useCallback(async (signal: AbortSignal) => {
    if (!open) return null;
    const { records } = await api<{ records: Named[] }>(
      `/api/capture/records?${new URLSearchParams({ target: database, field: field.id, q: asked.slice(0, 200) })}`, undefined, {}, signal,
    );
    return { query: asked, records };
  }, [open, asked, database, field.id]);
  useAbortableTask(load, {
    delay: asked ? DELAY : 0,
    onStart: () => setFound(null),
    onSuccess: (result) => {
      setFound(result);
      setActive(0);
    },
    onError: (error) => setFound({ query: asked, records: [], error: friendlyError(error) }),
  });
  useLayoutSync(() => {
    options.current?.querySelectorAll('[role="option"]').item(active)?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const shown = open && found?.query === asked ? found : null;
  const records = shown?.records.filter((r) => !chosen.includes(r.id)) ?? [];
  const choose = (record: Named) => {
    onChange({ value: field.multiple ? [...chosen, record.id] : [record.id], titles: { ...titles, [record.id]: record.title } });
    setQuery("");
    setActive(0);
    if (!field.multiple) setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else if (records.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + records.length) % records.length);
    } else if (e.key === "Enter") {
      // Never saves the capture while a record is being looked for.
      e.preventDefault();
      if (records[active]) choose(records[active]);
    } else if (e.key === "Escape") {
      // The capture stays open (searchHoldsEscape) while there is text.
      setQuery("");
    }
  };
  return (
    <>
      <Chosen items={chosen.map((r) => ({ id: r, title: titles?.[r] ?? "…" }))} onRemove={(r) => onChange({ value: chosen.filter((x) => x !== r) })} />
      {(field.multiple || !chosen.length) && (
        <div onBlur={(e) => !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) && setOpen(false)}>
          <div data-search-holds-escape="" className="flex min-w-0 flex-1 items-center gap-2 rounded-control border border-border bg-surface px-2.5 text-muted-foreground focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
            <MagnifyingGlass size={16} aria-hidden />
            <input
              type="search"
              role="combobox"
              className="min-w-0 flex-1 border-0 bg-transparent px-0 py-2 text-foreground shadow-none outline-none focus:shadow-none"
              aria-label={field.name}
              aria-expanded={records.length > 0}
              aria-controls={`${id}-list`}
              aria-autocomplete="list"
              aria-activedescendant={records.length ? `${id}-${active}` : undefined}
              autoComplete="off"
              spellCheck={false}
              value={query}
              placeholder={t("Eintrag suchen …", "Search record …")}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setOpen(true);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          {shown && (
            <div className="relative display-grid max-h-[min(15rem,35vh)] content-start gap-fixed-1 overflow-y-auto overscroll-contain rounded-md border border-border bg-surface p-1" role="listbox" id={`${id}-list`} aria-label={field.relation?.title || field.name} ref={options}>
              {records.map((record, i) => (
                <div
                  key={record.id}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className="flex min-h-8.5 min-w-0 cursor-pointer select-none items-center gap-2 rounded-control px-2 py-1.25 aria-selected:bg-hover aria-selected:font-medium aria-selected:text-primary max-sm:min-h-11 pointer-coarse:min-h-11"
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => choose(record)}
                >
                  <span className="truncate">{record.title}</span>
                </div>
              ))}
              {!records.length && (
                <p className="m-0 px-2 py-1.75 text-muted-foreground" role="presentation">
                  {shown.error || t("Nichts gefunden.", "Nothing found.")}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
