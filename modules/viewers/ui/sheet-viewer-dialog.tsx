"use client";
// The spreadsheet viewer (#402), opened by openSheet() through
// SheetViewerHost (modules/viewers/ui/sheet-viewer.tsx) and loaded on first use.
// Read-only: the cells come as text from the preview route
// (modules/viewers/sheet-preview.ts) – the first 5,000 rows and 200 columns of one
// sheet – and are shown as React text. Sheet tabs, column letters and row
// numbers stay in view while scrolling; the filter and the sort by a column
// only change what is shown, never the file. Only the rows in view (and a
// margin) are rendered, so long sheets scroll smoothly. A column's right
// edge (in the row of letters) is dragged to another width, fits the content
// with a double-click and takes the arrow keys; the widths stay while the
// viewer is open. A click or Enter on a cell shows its whole text in a bar
// below the table, so long texts can be read and copied on phones too
// (#2084, modules/shared/sheet-columns.ts). Column widths and
// the spacers' heights are set from script as CSS custom properties (no
// style attributes, proxy.ts).
//
// "As database" (#779): the shown sheet becomes a new database next to the
// file's page (POST …/sheet, modules/import-export/sheet-database.ts), which then opens; the
// file stays as it is. Offered only when the preview says the person may
// create a page there – never on published pages (their preview route
// does not say so).
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { useMemo, useCallback, useDeferredValue, useRef, useState, useId, type KeyboardEvent } from "react";
import { ArrowDown, ArrowUp, Database, DownloadSimple, FileCsv, FileXls, Info, MagnifyingGlass, X } from "@phosphor-icons/react";
import { useLocale, useT } from "@/modules/i18n/ui/i18n";
import { focusKeys, tabStop } from "@/modules/ui/ui/choice-keys";
import { OfficeEditLink } from "@/modules/files/ui/office-edit-link";
import { useViewerDialog } from "@/modules/ui/ui/use-viewer-dialog";
import { sheetAsDatabase } from "@/modules/files/ui/sheet-as-database";
import { localeTag } from "@/modules/i18n/i18n";
import { cellNumber } from "@/modules/shared/cell-number";
import { columnName, filterRows, sheetKindOf, sheetPreviewUrl, sortRows, type SheetPreview } from "@/modules/files/sheet-files";
import { cn } from "@/modules/ui/cn";
import { ViewerBar, ViewerDialog, ViewerMessage, ViewerNote, ViewerProblem, ViewerStage, ViewerTool, previewProblem, type PreviewProblem } from "@/modules/ui/ui/viewer-parts";
import { COLUMN_MAX, COLUMN_MIN, columnWidth, fitWidth, keyWidth, moveCell, startWidths } from "@/modules/shared/sheet-columns";

type State = { status: "loading" } | { status: "ready"; data: SheetPreview } | { status: PreviewProblem };

// Must match the rows' height (h-7, CELL below).
const ROW = 28;
// Rows rendered above and below those in view.
const MARGIN = 30;
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i;

// The grid: fixed layout, one height per row, no wrapping. Every cell, a
// header's or a row's; the column letters and the header row stay on top,
// the row numbers on the left (STICKY).
const CELL = "h-7 py-0 px-2 overflow-hidden border-r border-r-border border-b border-b-border text-left text-ellipsis whitespace-nowrap leading-6.75";
const STICKY = "position-sticky z-1 bg-surface text-secondary-text font-medium";
// A row number: in the header row also above the rows (z-3).
const NUMBER_CELL = "left-0 py-0 px-1.5 text-sm leading-6.75 text-right";
// The rows not rendered: spacers of the height of those above and below (--sheet-before, --sheet-after).
const SPACER = "h-0 p-0 border-0 border-none border-current text-foreground [tr:hover>&]:bg-hover";

// A cell as the spreadsheet shows it: a number in its format.
const shownCell = (data: SheetPreview, row: number, column: number, locale: string) => {
  const text = data.rows[row]?.[column] ?? "";
  const mark = text ? data.cellFormats?.[row]?.[column] : 0;
  return mark ? cellNumber(text, data.formats?.[mark - 1] ?? "", locale) : text;
};

// The row numbers' column, as in modules/viewers/ui/sheet-viewer.css.
const NUMBERS = 48;
// A cell by the sheet's own row and column: it stays the same one while the
// rows are sorted or filtered.
type Cell = { row: number; column: number };
// The table's width: its columns, one of them maybe being dragged.
const setTableWidth = (el: HTMLElement, widths: number[], drag: { column: number; width: number } | null) =>
  el.style.setProperty("--sheet-width", `${NUMBERS + widths.reduce((sum, w, c) => sum + (drag?.column === c ? drag.width : w), 0)}px`);
const SheetGrid = "table";
const sameCell = (a: Cell | null, row: number, column: number) => a?.row === row && a.column === column;

export default function SheetViewerDialog({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  const t = useT();
  const locale = localeTag(useLocale());
  const name = title || "CSV";
  const kind = sheetKindOf(name);
  const [sheet, setSheet] = useState(0);
  const tabsId = useId();
  const [state, setState] = useState<State>({ status: "loading" });
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const [header, setHeader] = useState(true);
  const [sort, setSort] = useState<{ column: number; descending: boolean } | null>(null);
  const [view, setView] = useState({ top: 0, height: 800 });
  const scroller = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [sheets, setSheets] = useState<string[]>([]);
  const [making, setMaking] = useState(false);
  // The widths the reader gave, by sheet and column ("0:3").
  const [sized, setSized] = useState<Record<string, number>>({});
  const drag = useRef<{ column: number; from: number; start: number; width: number } | null>(null);
  // The cell the keyboard is on, and the one whose text the bar shows.
  const [cursor, setCursor] = useState<Cell | null>(null);
  const [picked, setPicked] = useState<Cell | null>(null);
  const focusCursor = useRef(false);
  const inGrid = useRef(false);

  const loadPreview = useCallback(async (signal: AbortSignal): Promise<State> => {
    setState({ status: "loading" });
    const response = await fetch(sheetPreviewUrl(src, sheet), { credentials: "same-origin", signal });
    if (!response.ok) return { status: previewProblem(response.status) };
    const data: SheetPreview = await response.json();
    return { status: "ready", data };
  }, [src, sheet]);
  useAbortableTask(loadPreview, {
    onSuccess(next) {
      if (next.status === "ready") {
        setSheets(next.data.sheets);
        setSort(null);
        if (scroller.current) scroller.current.scrollTop = 0;
      }
      setState(next);
    },
    onError: () => setState({ status: "failed" }),
  });

  // Keys, focus in and back to the opener, the page held (#727).
  const dialog = useViewerDialog((event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.key !== "Escape") return;
    // Escape in a filled filter empties it first.
    const field = event.target;
    if (field instanceof HTMLInputElement && field.classList.contains("sheet-viewer-search") && field.value) return;
    // And an open cell closes before the viewer.
    if (picked) return closeCell();
    onClose();
  });

  const data = state.status === "ready" ? state.data : null;
  const rows = useMemo(() => data?.rows ?? [], [data?.rows]);
  const columns = data?.columns ?? 0;
  const first = header && rows.length > 1 ? 1 : 0;
  // The rows shown, as indices into `rows`: filtered, then sorted.
  const order = useMemo(() => {
    // Found by what is shown; sorted by the number itself.
    const shown = deferred.trim() && data?.formats ? rows.map((row, r) => row.map((_, c) => shownCell(data, r, c, locale))) : rows;
    const kept = filterRows(shown, deferred, first);
    return sort ? sortRows(rows, kept, sort.column, sort.descending) : kept;
  }, [rows, deferred, first, sort, data, locale]);
  const ownWidths = useMemo(
    () => startWidths(data?.formats ? rows.slice(0, 400).map((row, r) => row.map((_, c) => shownCell(data, r, c, locale))) : rows, columns),
    [rows, columns, data, locale],
  );
  const colWidths = useMemo(() => ownWidths.map((w, c) => sized[`${sheet}:${c}`] ?? w), [ownWidths, sized, sheet]);

  // The rows in view: from the scroll position, the body's offset (the
  // sticky header rows above it) and the stage's height.
  const head = (first ? 2 : 1) * ROW;
  const start = Math.max(0, Math.floor((view.top - head) / ROW) - MARGIN);
  const end = Math.min(order.length, Math.ceil((view.top + view.height) / ROW) + MARGIN);
  useLayoutSync(() => {
    const el = table.current;
    if (!el) return;
    el.style.setProperty("--sheet-before", `${start * ROW}px`);
    el.style.setProperty("--sheet-after", `${Math.max(0, order.length - end) * ROW}px`);
    setTableWidth(el, colWidths, drag.current);
  }, [start, end, order.length, colWidths]);
  useSubscription(() => {
    const el = scroller.current;
    if (!data || !el) return () => {};
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setView({ top: el.scrollTop, height: el.clientHeight }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("scroll", measure);
      resize.disconnect();
    };
  }, [data]);
  // Back to the top when the filter or the sort changes what is shown.
  const previous = useRef({ deferred, sort });
  useLayoutSync(() => {
    const changed = previous.current.deferred !== deferred || previous.current.sort !== sort;
    previous.current = { deferred, sort };
    if (changed && scroller.current) scroller.current.scrollTop = 0;
  }, [deferred, sort]);

  // A width while the edge is dragged: set on the column itself, without
  // rendering the cells for every pixel.
  const showWidth = (width: number) => {
    const el = table.current;
    if (!el || !drag.current) return;
    drag.current.width = width;
    el.querySelectorAll<HTMLElement>("col")[drag.current.column + 1]?.style.setProperty("--w", `${width}px`);
    setTableWidth(el, colWidths, drag.current);
  };
  const setWidth = (column: number, width: number) => setSized((all) => ({ ...all, [`${sheet}:${column}`]: width }));
  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.width !== d.from) setWidth(d.column, d.width);
  };
  const fitColumn = (column: number) => {
    const el = table.current;
    const pen = document.createElement("canvas").getContext("2d");
    if (!el || !data || !pen) return;
    const style = getComputedStyle(el);
    // The header row is a little bolder.
    pen.font = `600 ${style.fontSize} ${style.fontFamily}`;
    setWidth(column, fitWidth(rows.map((_, r) => shownCell(data, r, column, locale)), (text) => pen.measureText(text).width));
  };

  // The rows a key moves through: the header row, then those shown.
  const rowAt = (place: number) => (first ? (place === 0 ? 0 : order[place - 1]) : order[place]);
  const placeOf = useCallback((row: number) => (first ? (row === 0 ? 0 : order.indexOf(row) + 1 || -1) : order.indexOf(row)), [first, order]);
  const visible = order.slice(start, end);
  // One cell is in the tab order: the keyboard's, else the first in view.
  const stop: Cell =
    cursor && ((first && cursor.row === 0) || visible.includes(cursor.row))
      ? cursor
      : { row: first && view.top < ROW ? 0 : (order[Math.min(order.length - 1, Math.floor(view.top / ROW))] ?? 0), column: 0 };
  const cellElement = (cell: Cell) => table.current?.querySelector<HTMLElement>(`tr[data-row="${cell.row}"] > [data-column="${cell.column}"]`) ?? null;
  // Into view, clear of the letters, the header row and the row numbers.
  const reveal = useCallback((el: HTMLElement, headRow: boolean, sideways = true) => {
    const box = scroller.current;
    if (!box) return;
    const at = el.getBoundingClientRect();
    const room = box.getBoundingClientRect();
    const left = room.left + NUMBERS;
    const right = room.left + box.clientWidth;
    if (sideways) {
      if (at.left < left || at.width > right - left) box.scrollLeft += at.left - left;
      else if (at.right > right) box.scrollLeft += at.right - right;
    }
    if (headRow) return;
    const top = room.top + head;
    const bottom = room.top + box.clientHeight;
    if (at.top < top) box.scrollTop += at.top - top;
    else if (at.bottom > bottom) box.scrollTop += at.bottom - bottom;
  }, [head]);
  // The keyboard's cell takes the focus; one far away is scrolled to first
  // and focused once it is rendered.
  useLayoutSync(() => {
    if (focusCursor.current && cursor && (cursor.row === 0 || end >= start)) {
      const el = cellElement(cursor);
      if (el) {
        focusCursor.current = false;
        el.focus({ preventScroll: true });
        reveal(el, first === 1 && cursor.row === 0);
      } else if (scroller.current) scroller.current.scrollTop = Math.max(0, (placeOf(cursor.row) - first) * ROW);
      return;
    }
    // The focused cell was scrolled out of the rendered rows: the focus stays
    // in the viewer, on the table.
    if (inGrid.current && document.activeElement === document.body) {
      inGrid.current = false;
      scroller.current?.focus({ preventScroll: true });
    }
  }, [cursor, first, placeOf, reveal, start, end]);
  // The bar takes its room from the table: the cell stays in view above it.
  useLayoutSync(() => {
    const el = picked && table.current && cellElement(picked);
    if (el) reveal(el, first === 1 && picked.row === 0, false);
  }, [picked, first, reveal]);
  function closeCell() {
    const back = picked && cellElement(picked);
    setPicked(null);
    (back || scroller.current)?.focus({ preventScroll: true });
  }
  const cellOf = (target: EventTarget): Cell | null => {
    const el = target instanceof Element ? target.closest<HTMLElement>("[data-column]") : null;
    const row = el?.closest<HTMLElement>("tr[data-row]")?.dataset.row;
    return el && row !== undefined ? { row: Number(row), column: Number(el.dataset.column) } : null;
  };
  const gridKey = (e: KeyboardEvent<HTMLTableElement>) => {
    const cell = cellOf(e.target);
    if (!cell || e.altKey || e.nativeEvent.isComposing) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setCursor(cell);
      setPicked(cell);
      return;
    }
    const page = Math.floor(((scroller.current?.clientHeight ?? 0) - head) / ROW) - 1;
    const place = placeOf(cell.row);
    const next = place < 0 ? null : moveCell({ row: place, column: cell.column }, e.key, { rows: order.length + first, columns, page, ctrl: e.ctrlKey || e.metaKey });
    if (!next) return;
    e.preventDefault();
    const to = { row: rowAt(next.row), column: next.column };
    focusCursor.current = true;
    setCursor(to);
    // With the bar open, it follows.
    if (picked) setPicked(to);
  };

  const number = (n: number) => n.toLocaleString(locale);
  const cycleSort = (column: number) =>
    setSort((s) => (!s || s.column !== column ? { column, descending: false } : !s.descending ? { column, descending: true } : null));
  // The shown sheet as a new database, then opened (#779).
  async function asDatabase() {
    setMaking(true);
    if (!(await sheetAsDatabase(src, t, { sheet, header }, onClose))) setMaking(false);
  }
  const download = (
    <a className="icon-button" href={src} download={name} aria-label={t("Herunterladen", "Download")} title={t("Original herunterladen", "Download the original")}>
      <DownloadSimple size={18} />
    </a>
  );
  const cells = (count: number, row: number) =>
    Array.from({ length: count }, (_, c) => {
      const raw = rows[row]?.[c];
      const text = data ? shownCell(data, row, c, locale) : raw;
      return (
        <td
          key={c}
          data-column={c}
          tabIndex={sameCell(stop, row, c) ? 0 : -1}
          aria-selected={sameCell(picked, row, c)}
          className={cn(CELL, "text-foreground [tr:hover>&]:bg-hover", raw && NUMBER.test(raw) && "text-right")}
          title={text && text.length > 24 ? text : undefined}
        >
          {text}
        </td>
      );
    });

  return (
    // `sheet-viewer`, `sheet-viewer-filter`, `sheet-viewer-search`, `sheet-viewer-scroll`, `sheet-grid`,
    // `sheet-letters`, `sheet-head`, `sheet-number` and `sheet-spacer` stay as hooks for the tests, without styles.
    <ViewerDialog className="sheet-viewer" label={name} dialogRef={dialog}>
      <ViewerBar icon={kind === "csv" ? <FileCsv size={20} aria-hidden /> : <FileXls size={20} aria-hidden />} name={name} format={kind === "csv" ? "CSV" : kind === "numbers" ? "Numbers" : "XLSX"}>
        <OfficeEditLink src={src} name={name} look="tool" view />
        {data?.asDatabase && (
          <ViewerTool
            labelled
            disabled={making}
            aria-label={t("Als Datenbank", "As database")}
            title={t("Dieses Blatt als neue Datenbank neben der Seite erstellen – die Datei bleibt unverändert", "Create a new database from this sheet next to the page – the file stays unchanged")}
            onClick={asDatabase}
          >
            <Database size={18} aria-hidden />
            <span>{making ? t("Wird erstellt …", "Creating …") : t("Als Datenbank", "As database")}</span>
          </ViewerTool>
        )}
        {download}
        <button type="button" className="icon-button" aria-label={t("Schließen", "Close")} title={t("Schließen", "Close")} onClick={onClose}>
          <X size={18} />
        </button>
      </ViewerBar>
      {/* There while a sheet loads too (#731): switching sheets does not
          take the tools away and move the table up and back. On a phone the
          filter takes a row of its own. */}
      {(data || state.status === "loading") && (
        <div className="flex flex-wrap items-center gap-y-2 gap-x-2.5 py-2 pr-3 pl-4 border-b border-b-border bg-surface max-sm:py-1.5 max-sm:px-2.5">
          <div className="sheet-viewer-filter flex grow-0 shrink basis-80 items-center gap-1.5 min-w-0 h-8.5 py-0 px-2.5 border border-border rounded-[0.5rem] bg-background text-secondary-text focus-within:border-primary focus-within:outline-2 focus-within:outline-ring-soft max-sm:grow max-sm:basis-full max-sm:order-0">
            <MagnifyingGlass size={16} aria-hidden />
            <input
              type="search"
              className="sheet-viewer-search flex-1 min-w-0 h-full p-0 border-0 border-none border-current rounded-none bg-transparent shadow-off text-foreground text-base outline-none"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              placeholder={t("Zeilen filtern …", "Filter rows …")}
              aria-label={t("Zeilen filtern", "Filter rows")}
            />
          </div>
          <ViewerTool className="max-sm:order-1" aria-pressed={header} onClick={() => setHeader((h) => !h)} title={t("Erste Zeile als Kopfzeile oben halten", "Keep the first row at the top as the header")}>
            {t("Kopfzeile", "Header row")}
          </ViewerTool>
          <span className="ml-auto text-secondary-text text-md tabular-nums whitespace-nowrap max-sm:order-2" role="status">
            {!data
              ? null
              : deferred.trim()
                ? t(`${number(order.length)} von ${number(rows.length - first)} Zeilen`, `${number(order.length)} of ${number(rows.length - first)} rows`)
                : rows.length - first === 1 ? t("1 Zeile", "1 row") : t(`${number(rows.length - first)} Zeilen`, `${number(rows.length - first)} rows`)}
          </span>
        </div>
      )}
      {data?.truncated && (
        <ViewerNote>
          <Info size={16} aria-hidden />
          <span>
            {t(
              `Gezeigt werden höchstens die ersten ${number(data.limits.rows)} Zeilen und ${number(data.limits.columns)} Spalten – die ganze Tabelle bekommst du mit dem Download.`,
              `Showing at most the first ${number(data.limits.rows)} rows and ${number(data.limits.columns)} columns – download the file for all of it.`,
            )}
          </span>
        </ViewerNote>
      )}
      <ViewerStage plain {...(sheets.length > 1 ? { role: "tabpanel", id: `${tabsId}-panel`, "aria-labelledby": `${tabsId}-${sheet}` } : {})}>
        {data && (
          <div className="sheet-viewer-scroll absolute inset-0 overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2" ref={scroller} role="region" tabIndex={0} aria-label={t("Tabelle", "Spreadsheet")}>
            {columns === 0 ? (
              <ViewerMessage>{t("Dieses Blatt ist leer.", "This sheet is empty.")}</ViewerMessage>
            ) : (
              // Column widths (--w), the table's width and the spacers' heights are set from script.
              <SheetGrid
                className="sheet-grid w-(--sheet-width,auto) border-separate border-spacing-0 table-fixed text-md tabular-nums max-sm:text-sm"
                ref={table}
                role="grid"
                aria-readonly="true"
                aria-label={name}
                aria-rowcount={rows.length + 1}
                aria-colcount={columns + 1}
                onKeyDown={gridKey}
                onFocus={(e) => {
                  const cell = cellOf(e.target);
                  inGrid.current = !!cell;
                  if (cell && !sameCell(cursor, cell.row, cell.column)) setCursor(cell);
                }}
                onBlur={(e) => {
                  if (e.relatedTarget) inGrid.current = false;
                }}
                onClick={(e) => {
                  const cell = cellOf(e.target);
                  if (cell) setPicked(cell);
                }}
              >
                <colgroup>
                  <col className="w-12" />
                  {colWidths.map((w, c) => (
                    <col key={c} className="w-(--w,6rem)" ref={(el) => el?.style.setProperty("--w", `${drag.current?.column === c ? drag.current.width : w}px`)} />
                  ))}
                </colgroup>
                <thead>
                  <tr className="sheet-letters h-7">
                    <th className={cn(CELL, STICKY, "top-0 left-0 z-3 p-0 text-center")}>
                      <span className="sr-only">{t("Zeile", "Row")}</span>
                    </th>
                    {colWidths.map((width, c) => {
                      const sorted = sort?.column === c ? (sort.descending ? "descending" : "ascending") : undefined;
                      return (
                        <th key={c} className={cn(CELL, STICKY, "top-0 z-2 p-0 text-center aria-[sort=ascending]:bg-blue-light aria-[sort=ascending]:text-accent-strong aria-[sort=descending]:bg-blue-light aria-[sort=descending]:text-accent-strong")} aria-sort={sorted ?? "none"}>
                          <button
                            type="button"
                            className="inline-flex items-center justify-center gap-0.75 w-full h-full py-0 px-1 bg-transparent text-sm cursor-pointer [&:hover]:bg-hover [&:hover]:text-foreground focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2"
                            onClick={() => cycleSort(c)}
                            title={t(`Nach Spalte ${columnName(c)} sortieren (nur die Ansicht)`, `Sort by column ${columnName(c)} (view only)`)}
                          >
                            {columnName(c)}
                            {sorted === "ascending" ? <ArrowUp size={11} weight="bold" aria-hidden /> : sorted === "descending" ? <ArrowDown size={11} weight="bold" aria-hidden /> : null}
                          </button>
                          <span
                            className={cn(
                              "absolute inset-y-0 inset-e-0 z-1 w-2.5 cursor-col-resize touch-none",
                              "border-e-2 border-e-transparent mouse-only:hover:border-e-primary",
                              "focus-visible:border-e-primary focus-visible:outline-none",
                              "active:border-e-primary active:outline-none",
                              "pointer-coarse:w-6 pointer-coarse:max-w-2/5",
                              "pointer-coarse:after:absolute pointer-coarse:after:inset-y-2",
                              "pointer-coarse:after:inset-e-0.75 pointer-coarse:after:border-e-2",
                              "pointer-coarse:after:border-e-border",
                            )}
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={t(`Spalte ${columnName(c)}: Breite`, `Column ${columnName(c)}: width`)}
                            title={t("Ziehen ändert die Breite, Doppelklick passt sie an den Inhalt an", "Drag to change the width, double-click to fit the content")}
                            aria-valuenow={width}
                            aria-valuemin={COLUMN_MIN}
                            aria-valuemax={COLUMN_MAX}
                            tabIndex={0}
                            onPointerDown={(e) => {
                              if (e.button !== 0) return;
                              e.preventDefault();
                              e.currentTarget.focus({ preventScroll: true });
                              e.currentTarget.setPointerCapture(e.pointerId);
                              drag.current = { column: c, from: width, start: e.clientX, width };
                            }}
                            onPointerMove={(e) => {
                              if (drag.current?.column === c) showWidth(columnWidth(drag.current.from + e.clientX - drag.current.start));
                            }}
                            onPointerUp={endDrag}
                            onPointerCancel={endDrag}
                            onDoubleClick={() => fitColumn(c)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                return fitColumn(c);
                              }
                              const next = keyWidth(width, e.key, e.shiftKey);
                              if (next === null) return;
                              e.preventDefault();
                              setWidth(c, next);
                            }}
                          />
                        </th>
                      );
                    })}
                  </tr>
                  {first === 1 && (
                    <tr className="sheet-head h-7" data-row={0}>
                      <th className={cn(CELL, STICKY, NUMBER_CELL, "sheet-number top-7 z-3 border-b-border-strong")} scope="row">
                        1
                      </th>
                      {Array.from({ length: columns }, (_, c) => {
                        const text = data ? shownCell(data, 0, c, locale) : "";
                        return (
                          <th
                            key={c}
                            scope="col"
                            data-column={c}
                            tabIndex={sameCell(stop, 0, c) ? 0 : -1}
                            aria-selected={sameCell(picked, 0, c)}
                            title={text.length > 24 ? text : undefined}
                          >
                            {text}
                          </th>
                        );
                      })}
                    </tr>
                  )}
                </thead>
                <tbody>
                  <tr className="sheet-spacer h-auto" aria-hidden>
                    <td className={cn(CELL, SPACER, "h-(--sheet-before,0rem)")} colSpan={columns + 1} />
                  </tr>
                  {visible.map((index) => (
                    <tr key={index} data-row={index} aria-rowindex={index + 2}>
                      <th className="sheet-number" scope="row">
                        {index + 1}
                      </th>
                      {cells(columns, index)}
                    </tr>
                  ))}
                  <tr className="sheet-spacer h-auto" aria-hidden>
                    <td className={cn(CELL, SPACER, "h-(--sheet-after,0rem)")} colSpan={columns + 1} />
                  </tr>
                </tbody>
              </SheetGrid>
            )}
            {columns > 0 && !order.length && (
              <p className="position-sticky left-0 m-0 py-6 px-4 text-secondary-text text-base">
                {deferred.trim() ? t(`Keine Zeile enthält „${deferred.trim()}“.`, `No row contains “${deferred.trim()}”.`) : t("Keine weiteren Zeilen.", "No further rows.")}
              </p>
            )}
          </div>
        )}
        {state.status === "loading" && <ViewerMessage role="status">{t("Vorschau wird geladen …", "Loading preview …")}</ViewerMessage>}
        {state.status !== "loading" && state.status !== "ready" && (
          <ViewerProblem
            problem={state.status}
            text={state.status === "unreadable" ? t("Die Tabelle konnte nicht gelesen werden. Du kannst sie herunterladen.", "The spreadsheet could not be read. You can download it.") : undefined}
            src={src}
            name={name}
          />
        )}
      </ViewerStage>
      {data && picked && (
        <section className="flex shrink-0 items-start gap-2 border-t border-border bg-surface px-3 py-2" aria-label={t("Ausgewählte Zelle", "Selected cell")}>
          <strong>{`${columnName(picked.column)}${picked.row + 1}`}</strong>
          {/* Focusable: a long text scrolls with the keys. */}
          <p className="m-0 max-h-32 min-w-0 flex-1 overflow-auto whitespace-pre-wrap wrap-anywhere">
            {shownCell(data, picked.row, picked.column, locale) || <span className="muted">{t("Leer", "Empty")}</span>}
          </p>
          <button type="button" className="icon-button" aria-label={t("Zelle schließen", "Close cell")} title={t("Zelle schließen", "Close cell")} onClick={closeCell}>
            <X size={16} aria-hidden />
          </button>
        </section>
      )}
      {sheets.length > 1 && (
        <div className="flex shrink-0 gap-0.5 py-0 px-2 border-t border-t-border bg-surface overflow-x-auto" role="tablist" aria-label={t("Tabellenblätter", "Sheets||table")} onKeyDown={focusKeys}>
          {sheets.map((label, i) => (
            <button
              key={i}
              type="button"
              role="tab"
              id={`${tabsId}-${i}`}
              className="shrink-0 max-w-55 h-9 py-0 px-3.5 overflow-hidden rounded-control border-t-2 border-t-transparent bg-transparent text-secondary-text text-md text-ellipsis whitespace-nowrap cursor-pointer [&:hover:not([aria-selected=true])]:bg-hover [&:hover]:text-foreground aria-selected:border-t-primary aria-selected:bg-background aria-selected:text-foreground aria-selected:font-semibold focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2"
              aria-selected={i === sheet}
              aria-controls={`${tabsId}-panel`}
              tabIndex={tabStop(i, sheet)}
              onClick={() => setSheet(i)}
            >
              {label || t(`Blatt ${i + 1}`, `Sheet ${i + 1}`)}
            </button>
          ))}
        </div>
      )}
    </ViewerDialog>
  );
}
