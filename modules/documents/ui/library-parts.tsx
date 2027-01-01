"use client";
// What the library shows a book and its contents with: the card with the
// cover and the table of contents that folds. Used by the library itself
// (modules/documents/ui/library-view.tsx, library-home.tsx) and by the library block
// in a page (modules/documents/ui/library-nav.tsx, #1980), which marks where the
// reader is (`current`).
import { useId, useState } from "react";
import { BookOpen, CaretRight, Plus } from "@phosphor-icons/react";
import { useLocale, useT } from "@/modules/i18n/ui/i18n";
import { PageIcon } from "@/modules/ui/ui/ui";
import { EmptyState } from "@/modules/ui/ui/ui-kit";
import { CoverFrame } from "@/modules/document-model/ui/cover-frame";
import { relativeTime } from "@/modules/ui/ui/format";
import { shownPageIcon } from "@/modules/shared/page-kind-icon";
import { imageFileId } from "@/modules/ui/page-appearance";
import { pageLocationHash } from "@/modules/ui/page-location";
import { libraryHash, opensAsOverview, type LibraryPage } from "@/modules/document-model/library";

type T = ReturnType<typeof useT>;
export type ShownPage = Pick<LibraryPage, "id" | "title" | "icon" | "kind" | "cover">;
export type ShownEntry = { page: ShownPage; below: number };
export type ShownChapter = ShownEntry & { pages: ShownEntry[] };
export type ShownBook = { page: ShownPage; pages: number; chapters: { length: number }; updatedAt: string | null };
// The page being read and the way down to it, as ids: [book, chapter, …, page].
export type CurrentPath = readonly string[];

export const untitled = (t: T, title: string) => title || t("Ohne Titel", "Untitled");
export const pagesLabel = (t: T, n: number) => (n === 1 ? t("1 Seite", "1 page") : t(`${n} Seiten`, `${n} pages`));
// Where a chapter of the contents leads: its overview, or the page itself
// when it is not a document (a database as a chapter).
export const chapterHref = (spaceId: string, bookId: string, page: ShownPage) =>
  opensAsOverview(page, 1) ? `#${libraryHash(spaceId, bookId, page.id)}` : pageLocationHash({ pageId: page.id });
// The page itself, or something on the way to it.
const currentOf = (id: string, path: CurrentPath | undefined) => (path?.at(-1) === id ? "page" : path?.includes(id) ? "true" : undefined);

// `href`: a chapter shown as a card leads to its own overview.
export function BookCard({ book, spaceId, clock, href, current }: { book: ShownBook; spaceId: string; clock: number | null; href?: string; current?: CurrentPath }) {
  const t = useT();
  const locale = useLocale();
  const cover = book.page.cover || "";
  return (
    <a className="library-book relative flex flex-col h-full overflow-hidden [text-decoration:none]" href={href ?? `#${libraryHash(spaceId, book.page.id)}`} data-prefetch-page={book.page.id} aria-current={currentOf(book.page.id, current)}>
      {cover ? (
        <CoverFrame className="library-book-cover" cover={cover} image={!!imageFileId(cover)} />
      ) : (
        <span className="library-book-cover plain" aria-hidden />
      )}
      <span className="library-book-icon inline-flex items-center justify-center w-fixed-44 h-fixed-44 relative [background:var(--surface)] text-[length:theme(--spacing-fixed-24)]" aria-hidden>
        <PageIcon name={shownPageIcon(book.page.icon, book.page.kind)} size={26} />
      </span>
      <span className="library-book-title [font-weight:600] [line-height:1.35] wrap-anywhere">{untitled(t, book.page.title)}</span>
      <span className="library-book-meta flex flex-wrap gap-[theme(--spacing-fixed-2)_theme(--spacing-fixed-10)] pt-fixed-6 text-muted-foreground [font-size:var(--text-sm-plus)]">
        <span>{pagesLabel(t, book.pages)}</span>
        {book.chapters.length > 0 && (
          <span>{book.chapters.length === 1 ? t("1 Kapitel", "1 chapter") : t(`${book.chapters.length} Kapitel`, `${book.chapters.length} chapters`)}</span>
        )}
        {book.updatedAt && <span>{t(`Bearbeitet ${relativeTime(book.updatedAt, clock, locale)}`, `Edited ${relativeTime(book.updatedAt, clock, locale)}`)}</span>}
      </span>
    </a>
  );
}

// The table of contents: chapters with their pages, each chapter folds.
// `closed`: those folded at first; `label`: what it is the contents of,
// where the place has its own title; `pageHref`: where an entry of the second level leads.
export function Contents({
  chapters,
  hrefOf,
  pageHref,
  onAdd,
  current,
  closed: closedAtFirst,
  label,
}: {
  chapters: ShownChapter[];
  hrefOf: (chapter: ShownChapter) => string;
  pageHref?: (entry: ShownEntry, chapter: ShownChapter) => string;
  onAdd?: (chapter: ShownChapter) => void;
  current?: CurrentPath;
  closed?: readonly string[];
  label?: string;
}) {
  const t = useT();
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set(closedAtFirst));
  const baseId = useId();
  if (!chapters.length)
    return (
      <EmptyState
        size="sm"
        icon={<BookOpen />}
        title={t("Noch keine Kapitel", "No chapters yet")}
        text={t("Kapitel ordnen die Seiten des Buchs – erstelle das erste.", "Chapters hold the book's pages – create the first one.")}
      />
    );
  return (
    <nav aria-label={label || t("Inhaltsverzeichnis", "Table of contents")}>
      {!label && <h2 className="library-contents-heading m-[0_0_theme(--spacing-fixed-10)] text-muted-foreground [font-size:var(--text-sm)] [font-weight:600] [letter-spacing:0.04em] uppercase">{t("Inhalt", "Contents")}</h2>}
      <ol className="library-contents m-[0] p-[0] [list-style:none] [background:var(--surface)]">
        {chapters.map((chapter, i) => {
          const open = !closed.has(chapter.page.id);
          const listId = `${baseId}-${i}`;
          return (
            <li key={chapter.page.id} className="library-chapter">
              <div className="library-chapter-row flex items-center gap-fixed-6 min-h-fixed-46 p-[theme(--spacing-fixed-4)_theme(--spacing-fixed-10)_theme(--spacing-fixed-4)_theme(--spacing-fixed-6)]">
                {chapter.pages.length > 0 ? (
                  <button
                    type="button"
                    className="icon-button library-fold"
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-label={open ? t(`${untitled(t, chapter.page.title)} zuklappen`, `Collapse ${untitled(t, chapter.page.title)}`) : t(`${untitled(t, chapter.page.title)} aufklappen`, `Expand ${untitled(t, chapter.page.title)}`)}
                    onClick={() =>
                      setClosed((prev) => {
                        const next = new Set(prev);
                        if (open) next.add(chapter.page.id);
                        else next.delete(chapter.page.id);
                        return next;
                      })
                    }
                  >
                    <CaretRight size={12} className={open ? "open" : undefined} aria-hidden />
                  </button>
                ) : (
                  <span className="library-fold" aria-hidden />
                )}
                <span className="library-chapter-number flex-none min-w-fixed-18 text-muted-foreground [font-size:var(--text-md)] [font-variant-numeric:tabular-nums] text-right" aria-hidden>
                  {i + 1}
                </span>
                <a className="library-chapter-link flex-1 p-[theme(--spacing-fixed-6)_theme(--spacing-fixed-4)] [font-weight:600]" href={hrefOf(chapter)} data-prefetch-page={chapter.page.id} aria-current={currentOf(chapter.page.id, current)}>
                  <PageIcon name={shownPageIcon(chapter.page.icon, chapter.page.kind)} size={16} />
                  <span>{untitled(t, chapter.page.title)}</span>
                </a>
                <span className="library-count flex-none text-muted-foreground [font-size:var(--text-sm-plus)] whitespace-nowrap">{pagesLabel(t, chapter.below)}</span>
                {onAdd && (
                  <button
                    type="button"
                    className="icon-button library-add"
                    title={t(`Seite in ${untitled(t, chapter.page.title)} hinzufügen`, `Add page in ${untitled(t, chapter.page.title)}`)}
                    aria-label={t(`Seite in ${untitled(t, chapter.page.title)} hinzufügen`, `Add page in ${untitled(t, chapter.page.title)}`)}
                    onClick={() => onAdd(chapter)}
                  >
                    <Plus size={14} />
                  </button>
                )}
              </div>
              {chapter.pages.length > 0 && open && (
                <ul id={listId} className="library-pages">
                  {chapter.pages.map((entry) => (
                    <ContentsPage key={entry.page.id} entry={entry} href={pageHref?.(entry, chapter)} current={current} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export function ContentsPage({ entry, href, current }: { entry: ShownEntry; href?: string; current?: CurrentPath }) {
  const t = useT();
  return (
    <li>
      <a href={href ?? pageLocationHash({ pageId: entry.page.id })} data-prefetch-page={entry.page.id} aria-current={currentOf(entry.page.id, current)}>
        <PageIcon name={shownPageIcon(entry.page.icon, entry.page.kind)} size={15} />
        <span>{untitled(t, entry.page.title)}</span>
      </a>
      {entry.below > 0 && <span className="library-count flex-none text-muted-foreground [font-size:var(--text-sm-plus)] whitespace-nowrap">+{entry.below}</span>}
    </li>
  );
}
