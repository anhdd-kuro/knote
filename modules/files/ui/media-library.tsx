"use client";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { displayDate } from "@/modules/shared/display-date";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { FILES_BULK_MAX } from "@/modules/shared/bulk-limits";
import { useT } from "@/modules/i18n/ui/i18n";
import { choiceKeys, tabStop } from "@/modules/ui/ui/choice-keys";
import { openPdfPanel } from "@/modules/ui/ui/pdf-loader";
import { FileThumb, fileViewerProps } from "./file-thumb";
import { fileMenu, readableFile } from "./file-menu";
import { useItemMenu } from "@/modules/ui/ui/item-menu";
import { LoadFailed, SlowLoad } from "@/modules/ui/ui/load-state";
import { reportError, api, Modal } from "@/modules/ui/ui/ui";
import { showUndo } from "@/modules/ui/ui/toast";
import { Button, EmptyState } from "@/modules/ui/ui/ui-kit";
import { ContextMenu, type ContextMenuItem } from "@/modules/ui/ui/context-menu";
import { sheetAsDatabase } from "./sheet-as-database";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { FILE_REPLACED_EVENT } from "@/modules/ui/ui/file-content";
import { openFileVersions, uploadFileVersion } from "./file-version-requests";
import { MediaDuplicates, type MergeFiles } from "./media-duplicates";
import { FileNameField } from "./file-name-field";
import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  ArrowsMerge,
  FolderSimple,
  Images,
  SidebarSimple,
  LockSimple,
  PencilSimple,
  Trash,
  UploadSimple,
} from "@phosphor-icons/react";
import type { MediaItem, MediaKind, MediaUsage } from "@/modules/files/media-library";

// i18n-table: 2 – [kind, German, English]
const kinds: [MediaKind, string, string][] = [
  ["all", "Alle", "All"],
  ["image", "Bilder", "Images"],
  ["video", "Videos", "Videos"],
  ["audio", "Audio", "Audio"],
  ["pdf", "PDF", "PDF"],
  // 3D models and 2D drawings (DXF, DWG) alike: the kind is "model".
  ["model", "3D/CAD", "3D/CAD"],
  ["other", "Sonstige", "Other"],
];
const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString(LOCALE_TAG, { maximumFractionDigits: 1 })} MB`;

type TrashFiles = { action: "file.restore"; fileId: string } | { action: "file.delete"; fileIds: string[] } | { action: "files.deleteUnused"; workspaceId: string; kind: MediaKind; query: string };
type Act = (b: TrashFiles | MergeFiles) => Promise<{ files?: number; merged?: number; offline?: boolean } | null>;

// A file uploaded into a conversation (#951): its message.
const openChat = (item: MediaItem) => {
  if (!item.chat) return;
  window.location.hash = `chat/${item.chat.channelId}/${item.chat.messageId}`;
};

// All files of the pages you can read in this workspace. Files nothing
// refers to any more are marked "Nicht verwendet"; those you may edit can be
// moved to the trash, one, several or all unused at once (#164,
// modules/files/file-trash.ts). "Duplikate" lists files that are there more than once
// and merges them; a file can become a record of a database or go into a
// page without being copied (#947).
export type MediaTargetMode = "record" | "page";
// What the shell's dialog gets (modules/app-shell/ui/media-target-dialog.tsx).
export type MediaTargetProps = {
  mode: MediaTargetMode;
  file: Pick<MediaItem, "id" | "name">;
  workspaceId: string;
  onClose: () => void;
  // Done: what to say, and the page to open from the message.
  onDone: (message: string, pageId: string) => void;
};

// What the shell's dialog for moving and copying into a folder gets (#1658,
// modules/folders/ui/folder-target-dialog.tsx).
export type FolderTargetProps = {
  mode: "move" | "copy";
  files: MediaItem[];
  // The folder the files are in (null: a file of another page).
  fromId: string | null;
  workspaceId: string;
  onClose: () => void;
  onDone: (message: string, folderId: string) => void;
};

export function MediaLibrary({
  workspaceId,
  act,
  onOpen,
  onOpenTrash,
  onUpload,
  renderTarget,
  renderFolderTarget,
}: {
  workspaceId: string;
  act: Act;
  // The dialog of "Als Eintrag in Datenbank" and "In Seite einfügen" (#947),
  // which shows the pickers of documents and databases and so comes from the
  // shell (modules/app-shell/ui/media-target-dialog.tsx); without it those
  // are not offered.
  renderTarget?: (props: MediaTargetProps) => ReactNode;
  // The same for "In Ordner kopieren" and "Verschieben"; left out while the
  // workspace has no folder.
  renderFolderTarget?: (props: FolderTargetProps) => ReactNode;
  onOpen: (pageId: string) => void;
  onOpenTrash: () => void;
  // "Hochladen …" (#569): files as pages of their own in a chosen space.
  onUpload?: () => void;
}) {
  const t = useT();
  const blockedReason = (why: NonNullable<MediaItem["deleteBlocked"]>) =>
    why === "locked"
      ? t("Die Seite ist schreibgeschützt: Hebe den Schreibschutz auf, um die Datei zu löschen.", "The page is read-only: switch that off in the page menu to delete the file.")
      : t("Du kannst diese Seite nur lesen und die Datei deshalb nicht löschen.", "You can only read this page, so you can't delete the file.")
  const [kind, setKind] = useState<MediaKind>("all"),
    [usage, setUsage] = useState<MediaUsage | "duplicates">("all"),
    [duplicates, setDuplicates] = useState(0),
    [target, setTarget] = useState<{ mode: MediaTargetMode; item: MediaItem } | null>(null),
    [folderTarget, setFolderTarget] = useState<{ mode: "move" | "copy"; item: MediaItem } | null>(null),
    [placed, setPlaced] = useState<{ text: string; pageId: string } | null>(null),
    [query, setQuery] = useState(""),
    [items, setItems] = useState<MediaItem[]>([]),
    [total, setTotal] = useState(0),
    [bytes, setBytes] = useState(0),
    [unused, setUnused] = useState(0),
    [unusedDeletable, setUnusedDeletable] = useState(0),
    [loading, setLoading] = useState(true),
    [error, setError] = useState<unknown>(null),
    [selected, setSelected] = useState<Set<string>>(new Set()),
    [confirmUnused, setConfirmUnused] = useState(false),
    [busy, setBusy] = useState(false),
    // The file whose name is a field now (#1138).
    [renaming, setRenaming] = useState<string | null>(null),
    [notice, setNotice] = useState(""),
    [reload, setReload] = useState(0);
  const requested = useRef(0);
  // A file's menu (#796): right click, a long press on touch screens or
  // Shift+F10 / the context menu key.
  const { menu, setMenu, menuHandlers } = useItemMenu<MediaItem>();
  const chatPlace = (item: MediaItem) =>
    item.chat?.kind === "direct"
      ? t("Direktnachricht", "Direct message")
      : item.chat?.general
        ? t("#Allgemein", "#General")
        : item.chat?.name
          ? `#${item.chat.name}`
          : t("Chat", "Chat");
  function menuItems(item: MediaItem, element: HTMLElement): ContextMenuItem[] {
    // Into a page or a folder: with the workspace's pages, not from a chat.
    const placeable = !!renderTarget && !item.chat;
    const folders = !!renderFolderTarget && !item.chat;
    return fileMenu(t, {
      // Of an encrypted space the browser only gets what nobody can read.
      ...(!item.encrypted && readableFile(item, t)),
      open: () => element.querySelector<HTMLElement>(".media-thumb")?.click(),
      asDatabase: item.asDatabase ? () => { sheetAsDatabase(item.url, t).catch(reportError); } : undefined,
      ...(placeable && { asRecord: () => setTarget({ mode: "record", item }), insert: () => setTarget({ mode: "page", item }) }),
      ...(folders && { move: item.folder && item.canDelete ? () => setFolderTarget({ mode: "move", item }) : undefined, copyTo: () => setFolderTarget({ mode: "copy", item }) }),
      rename: item.canRename ? () => setRenaming(item.id) : undefined,
      ...(item.canVersion && { newVersion: () => uploadFileVersion(item), versions: () => openFileVersions(item) }),
      place: item.chat ? { kind: "chat", title: "", run: () => openChat(item) } : { kind: item.folder ? "folder" : "page", title: item.pageTitle, run: () => onOpen(item.pageId) },
      trash: item.canDelete ? { run: () => { trash([item.id]).catch(reportError); }, disabled: busy } : undefined,
    });
  }
  const active = useRef<AbortSignal | null>(null);
  const load = useCallback(async (offset: number, signal: AbortSignal) => {
    const request = ++requested.current;
    setLoading(true);
    setError(null);
    const fetchPage = async () => {
      const data = await api<{ items: MediaItem[]; total: number; bytes: number; unused?: number; unusedDeletable?: number; duplicates?: number }>(
        `/api/media?${new URLSearchParams({
          workspace: workspaceId,
          kind,
          usage: usage === "duplicates" ? "all" : usage,
          // Files uploaded into chat conversations (#951) as well.
          chat: "1",
          q: query,
          offset: String(offset),
        })}`,
        undefined,
        {},
        signal,
      );
      if (signal.aborted || request !== requested.current) return;
      setItems((current) =>
        offset ? [...current, ...data.items] : data.items,
      );
      setTotal(data.total);
      setBytes(data.bytes);
      setUnused(data.unused || 0);
      setUnusedDeletable(data.unusedDeletable || 0);
      setDuplicates(data.duplicates || 0);
    };
    try {
      await fetchPage();
    } catch (e) {
      if (!signal.aborted && request === requested.current && e instanceof Error && e.name !== "AbortError") setError(e);
    }
    if (!signal.aborted && request === requested.current) setLoading(false);
  }, [workspaceId, kind, usage, query]);
  const firstPage = useCallback((signal: AbortSignal) => {
    active.current = signal;
    return load(0, signal);
  }, [load]);
  useAbortableTask(firstPage, {
    delay: 200,
    reload,
    onStart: () => setSelected(new Set()),
    onError: setError,
  });
  function loadMore() {
    const signal = active.current;
    if (signal && !signal.aborted) load(items.length, signal).catch(console.error);
  }
  // Files uploaded as pages meanwhile (#569) show up here too.
  useWindowListener("flowplan:pages-changed", () => setReload((n) => n + 1));
  // A new version (#1659): its size and picture.
  useWindowListener(FILE_REPLACED_EVENT, () => setReload((n) => n + 1));
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const moved = (count: number) =>
    setNotice(
      count === 1
        ? t("1 Datei in den Papierkorb verschoben.", "1 file moved to the trash.")
        : t(`${count} Dateien in den Papierkorb verschoben.`, `${count} files moved to the trash.`),
    );
  // Picked files go at once and are offered back, as in a folder; all unused
  // ones asked before and are counted at the top (moved).
  async function trash(ids: string[]) {
    if (!ids.length || busy) return;
    setBusy(true);
    const work = async () => {
      const name = ids.length === 1 && items.find((i) => i.id === ids[0])?.name;
      if (await act({ action: "file.delete", fileIds: ids })) {
        setNotice("");
        setReload((n) => n + 1);
        showUndo(name ? t(`„${name}“ in den Papierkorb verschoben.`, `“${name}” moved to the trash.`) : t(`${ids.length} Dateien in den Papierkorb verschoben.`, `${ids.length} files moved to the trash.`), async () => {
          for (const fileId of ids) if (!(await act({ action: "file.restore", fileId }))) break;
          setReload((n) => n + 1);
        });
      }
    };
    await work().finally(() => {
      setBusy(false);
    });
  }
  async function trashUnused() {
    setBusy(true);
    const work = async () => {
      const result = await act({ action: "files.deleteUnused", workspaceId, kind, query });
      if (result) {
        setConfirmUnused(false);
        moved(result.files ?? 0);
        setReload((n) => n + 1);
      }
    };
    await work().finally(() => {
      setBusy(false);
    });
  }
  const selectable = items.filter((i) => i.canDelete);
  return (
    <div className="utility-content media-library">
      <div className="utility-title">
        <Images size={30} />
        <h1>{t("Medien", "Media")}</h1>
        <p>
          {t("Bilder, Videos und Dateien aus allen Seiten, die du lesen kannst.", "Images, videos and files from all pages you can read.")}
          {total > 0 && (
            <>
              {" "}
              {total === 1 ? t("1 Datei", "1 file") : t(`${total} Dateien`, `${total} files`)} · {size(bytes)}
            </>
          )}
        </p>
        {onUpload && (
          <div className="utility-title-actions">
            <button type="button" className="button compact" onClick={onUpload}>
              <UploadSimple size={15} aria-hidden="true" />
              {t("Hochladen …", "Upload …")}
            </button>
          </div>
        )}
      </div>
      <div className="media-filters flex flex-wrap items-center justify-between gap-fixed-8 mb-fixed-16">
        <div role="radiogroup" aria-label={t("Medientyp", "Media type")} onKeyDown={choiceKeys}>
          {kinds.map(([id, de, en], i) => (
            <button
              key={id}
              role="radio"
              aria-checked={kind === id}
              tabIndex={tabStop(i, kinds.findIndex(([x]) => x === kind))}
              className={`chip${kind === id ? " active" : ""}`}
              onClick={() => setKind(id)}
            >
              {t(de, en)}
            </button>
          ))}
        </div>
        <input
          type="search"
          aria-label={t("Dateien suchen", "Search files")}
          placeholder={t("Dateiname suchen …", "Search file name …")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="media-usage flex flex-wrap items-center justify-between gap-fixed-8 m-[calc(-1*theme(--spacing-fixed-8))_0_theme(--spacing-fixed-16)]">
        <div role="radiogroup" aria-label={t("Verwendung", "Usage||whether files are used")} onKeyDown={choiceKeys}>
          <button
            role="radio"
            aria-checked={usage === "all"}
            tabIndex={usage === "all" ? 0 : -1}
            className={`chip${usage === "all" ? " active" : ""}`}
            onClick={() => setUsage("all")}
          >
            {t("Alle Dateien", "All files")}
          </button>
          <button
            role="radio"
            aria-checked={usage === "unused"}
            tabIndex={usage === "unused" ? 0 : -1}
            className={`chip${usage === "unused" ? " active" : ""}`}
            onClick={() => setUsage("unused")}
          >
            {t(`Nicht verwendet (${unused})`, `Not used (${unused})`)}
          </button>
          <button
            role="radio"
            aria-checked={usage === "duplicates"}
            tabIndex={usage === "duplicates" ? 0 : -1}
            className={`chip${usage === "duplicates" ? " active" : ""}`}
            onClick={() => setUsage("duplicates")}
          >
            {t(`Duplikate (${duplicates})`, `Duplicates (${duplicates})`)}
          </button>
        </div>
        {usage === "unused" && unusedDeletable > 0 && (
          <button className="button danger compact" disabled={busy} onClick={() => setConfirmUnused(true)}>
            <Trash />
            {t("Alle unbenutzten in den Papierkorb …", "Move all unused to the trash …")}
          </button>
        )}
      </div>
      {duplicates > 0 && usage !== "duplicates" && (
        <p className="media-notice m-[0_0_theme(--spacing-fixed-12)] text-secondary-text media-duplicate-hint inline-flex items-center gap-fixed-6">
          <ArrowsMerge size={15} aria-hidden="true" />
          {duplicates === 1 ? t("1 Duplikat", "1 duplicate") : t(`${duplicates} Duplikate`, `${duplicates} duplicates`)}
          <button className="text-button" onClick={() => setUsage("duplicates")}>
            {t("Anzeigen", "Show")}
          </button>
        </p>
      )}
      {placed && (
        <p className="media-notice m-[0_0_theme(--spacing-fixed-12)] text-secondary-text" role="status">
          {placed.text}{" "}
          <button className="text-button" onClick={() => onOpen(placed.pageId)}>
            {t("Öffnen", "Open")}
          </button>
        </p>
      )}
      {notice && (
        <p className="media-notice m-[0_0_theme(--spacing-fixed-12)] text-secondary-text" role="status">
          {notice}{" "}
          <button className="text-button" onClick={onOpenTrash}>
            {t("Papierkorb öffnen", "Open trash")}
          </button>
        </p>
      )}
      {selected.size > 0 && (
        <div className="media-selection-bar position-sticky top-[0] z-3 flex flex-wrap items-center gap-[theme(--spacing-fixed-4)_theme(--spacing-fixed-12)] m-[0_0_theme(--spacing-fixed-12)] p-[theme(--spacing-fixed-6)_theme(--spacing-fixed-10)] rounded-[theme(--spacing-fixed-8)] [background:var(--surface)] [box-shadow:theme(--selection-bar-shadow)] [font-size:var(--text-md)]" role="toolbar" aria-label={t("Dateiauswahl", "File selection")}>
          <span>{selected.size} {t("ausgewählt", "selected")}</span>
          {selected.size < selectable.length && (
            <button className="text-button" onClick={() => setSelected(new Set(selectable.map((i) => i.id)))}>
              {t("Alle auswählen", "Select all")}
            </button>
          )}
          <button className="text-button danger" disabled={busy || selected.size > FILES_BULK_MAX} onClick={() => trash([...selected]).catch(console.error)}>
            {t("In den Papierkorb", "Move to trash")}
          </button>
          {/* All or nothing on the server, up to FILES_BULK_MAX files (#675). */}
          {selected.size > FILES_BULK_MAX && (
            <span className="muted" role="status">
              {t(`Höchstens ${FILES_BULK_MAX} Dateien auf einmal.`, `At most ${FILES_BULK_MAX} files at a time.`)}
            </span>
          )}
          <button className="text-button" onClick={() => setSelected(new Set())}>
            {t("Auswahl aufheben", "Clear selection")}
          </button>
        </div>
      )}
      {error !== null && <LoadFailed size={items.length ? "sm" : undefined} error={error} onRetry={() => setReload((n) => n + 1)} />}
      {loading && !items.length && <SlowLoad onRetry={() => setReload((n) => n + 1)} />}
      {usage === "duplicates" && (
        <MediaDuplicates
          workspaceId={workspaceId}
          kind={kind}
          query={query}
          act={act}
          onOpen={onOpen}
          onMerged={(count) => {
            moved(count);
            setReload((n) => n + 1);
          }}
        />
      )}
      {usage !== "duplicates" && (
        <ul className="media-grid [list-style:none] p-[0] m-[0_0_theme(--spacing-fixed-16)] display-grid gap-fixed-12" aria-label={t("Dateien", "Files")}>
          {items.map((item) => (
            <li key={item.id} className={`media-item${selected.has(item.id) ? " is-selected" : ""}`} data-own-menu="" {...menuHandlers(item)}>
              <a
                className="media-thumb"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t(`${item.name} öffnen`, `Open ${item.name}`)}
                {...fileViewerProps(item)}
              >
                <FileThumb file={item} />
              </a>
              {item.canDelete && (
                <label className="media-select absolute top-fixed-6 left-fixed-6 inline-flex p-fixed-3" title={t("Auswählen", "Select")}>
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    onChange={() => toggle(item.id)}
                    aria-label={t(`${item.name} auswählen`, `Select ${item.name}`)}
                  />
                </label>
              )}
              {item.unused && <span className="media-unused absolute top-fixed-6 right-fixed-6 p-[theme(--spacing-fixed-1)_theme(--spacing-fixed-7)] rounded-control [background:var(--bg)] [box-shadow:theme(--media-unused-shadow)] text-secondary-text [font-size:var(--text-sm)] [font-weight:600] pointer-events-none">{t("Nicht verwendet", "Not used")}</span>}
              {renaming === item.id ? (
                <FileNameField
                  fileId={item.id}
                  name={item.name}
                  onDone={(name) => {
                    setRenaming(null);
                    if (name) setItems((current) => current.map((i) => (i.id === item.id ? { ...i, name } : i)));
                  }}
                />
              ) : (
                <span className="media-name" title={item.name}>
                  {item.name}
                </span>
              )}
              <small className="muted">
                {size(item.size)} ·{" "}
                {displayDate(new Date(item.created_at.replace(" ", "T") + "Z"))}
              </small>
              <span className="media-actions flex items-center justify-between gap-fixed-4 min-w-[0]">
                {item.chat ? (
                  <button className="text-button media-page" onClick={() => openChat(item)} title={t("Im Chat öffnen", "Open in the chat")}>
                    {chatPlace(item)}
                  </button>
                ) : (
                  <button
                    className="text-button media-page"
                    onClick={() => onOpen(item.pageId)}
                    title={
                      item.folder
                        ? t(`Ordner „${item.pageTitle}“ öffnen`, `Open folder “${item.pageTitle}”`)
                        : t(`Seite „${item.pageTitle}“ öffnen`, `Open page “${item.pageTitle}”`)
                    }
                  >
                    {item.folder && (
                      <>
                        <FolderSimple size={13} aria-hidden="true" /> <span className="sr-only">{t("Ordner:", "Folder:")} </span>
                      </>
                    )}
                    {item.pageTitle}
                  </button>
                )}
                {item.kind === "pdf" && (
                  <button
                    type="button"
                    className="icon-button media-side-panel"
                    onClick={() => openPdfPanel(item.url, item.name)}
                    title={t("Im Seitenfenster öffnen", "Open in side panel")}
                    aria-label={t(`${item.name} im Seitenfenster öffnen`, `Open ${item.name} in the side panel`)}
                  >
                    <SidebarSimple size={15} />
                  </button>
                )}
                {item.canRename && (
                  <button
                    type="button"
                    className="icon-button media-rename"
                    onClick={() => setRenaming(item.id)}
                    title={t("Umbenennen", "Rename")}
                    aria-label={t(`${item.name} umbenennen`, `Rename ${item.name}`)}
                  >
                    <PencilSimple size={15} />
                  </button>
                )}
                {item.canDelete && (
                  <button
                    className="icon-button media-delete"
                    disabled={busy}
                    onClick={() => trash([item.id]).catch(console.error)}
                    title={t("In den Papierkorb", "Move to trash")}
                    aria-label={t(`${item.name} in den Papierkorb`, `Move ${item.name} to the trash`)}
                  >
                    <Trash size={15} />
                  </button>
                )}
                {!item.canDelete && item.deleteBlocked && (
                  // Said instead of leaving the trash out (#911).
                  <span
                    className="icon-button media-delete media-delete-blocked"
                    role="img"
                    title={blockedReason(item.deleteBlocked)}
                    aria-label={blockedReason(item.deleteBlocked)}
                  >
                    <LockSimple size={15} />
                  </span>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {usage !== "duplicates" && !loading && !items.length && error === null && (
        <EmptyState
          icon={<Images />}
          title={t("Keine Dateien", "No files")}
          text={
            usage === "unused" && !query && kind === "all"
              ? t("Alle Dateien werden verwendet.", "Every file is in use.")
              : query || kind !== "all" || usage !== "all"
                ? t("Keine Datei passt zu diesem Filter.", "No file matches this filter.")
                : t("Lade Bilder oder Dateien in eine Seite hoch.", "Upload images or files to a page.")
          }
          action={
            (query || kind !== "all" || usage !== "all") && (
              <Button
                onClick={() => {
                  setQuery("");
                  setKind("all");
                  setUsage("all");
                }}
              >
                {t("Filter zurücksetzen", "Reset filters")}
              </Button>
            )
          }
        />
      )}
      {usage !== "duplicates" && items.length < total && (
        <button
          className="button"
          disabled={loading}
          onClick={loadMore}
        >
          {t("Weitere laden", "Load more")}
        </button>
      )}
      {target &&
        renderTarget?.({
          mode: target.mode,
          file: target.item,
          workspaceId,
          onClose: () => setTarget(null),
          onDone: (text, pageId) => {
            setTarget(null);
            setPlaced({ text, pageId });
          },
        })}
      {folderTarget &&
        renderFolderTarget?.({
          mode: folderTarget.mode,
          files: [folderTarget.item],
          fromId: folderTarget.item.folder ? folderTarget.item.pageId : null,
          workspaceId,
          onClose: () => setFolderTarget(null),
          onDone: (text, pageId) => {
            setFolderTarget(null);
            setPlaced({ text, pageId });
            setReload((n) => n + 1);
          },
        })}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} label={menu.item.name} items={menuItems(menu.item, menu.element)} onClose={() => setMenu(null)} />
      )}
      <Modal sheet
        open={confirmUnused}
        onClose={() => !busy && setConfirmUnused(false)}
        title={t("Alle unbenutzten in den Papierkorb", "Move all unused to the trash")}
      >
        <p>
          {unusedDeletable === 1
            ? t(
                "1 Datei, die in keiner Seite, keinem Eintrag, Whiteboard oder Kommentar mehr vorkommt, in den Papierkorb verschieben?",
                "Move 1 file that no page, record, whiteboard or comment uses any more to the trash?",
              )
            : t(
                `${unusedDeletable} Dateien, die in keiner Seite, keinem Eintrag, Whiteboard oder Kommentar mehr vorkommen, in den Papierkorb verschieben?`,
                `Move ${unusedDeletable} files that no page, record, whiteboard or comment uses any more to the trash?`,
              )}{" "}
          {t(
            "Ältere Versionen im Versionsverlauf können sie noch zeigen: Sobald sie endgültig gelöscht sind, erscheint dort ein Platzhalter für eine fehlende Datei. Bis dahin kannst du sie aus dem Papierkorb wiederherstellen.",
            "Older versions in the version history may still show them: once they are deleted for good, a placeholder for a missing file appears there instead. Until then you can restore them from the trash.",
          )}
        </p>
        <div className="modal-actions">
          <button className="button" disabled={busy} onClick={() => setConfirmUnused(false)}>
            {t("Abbrechen", "Cancel")}
          </button>
          <button className="button danger" disabled={busy} onClick={() => trashUnused().catch(console.error)}>
            {t("In den Papierkorb", "Move to trash")}
          </button>
        </div>
      </Modal>
    </div>
  );
}
