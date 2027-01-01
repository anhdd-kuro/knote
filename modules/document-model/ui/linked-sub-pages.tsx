"use client";
// Linked records among the sub-pages (#2013, modules/document-model/linked-sub-pages.ts): one
// group per relation with "Bei den Unterseiten zeigen", below the sub-pages
// of a record (modules/databases/ui/record-sub-pages.tsx) or a page
// (modules/documents/ui/page-chrome.tsx). Each group folds, and so do the sub-pages
// themselves once there are both.
import { useId, useState, type MouseEvent, type ReactNode } from "react";
import { ArrowUpRight, CaretRight } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { PageIcon } from "@/modules/ui/ui/ui";
import { parseSubPageFolds, SUBPAGE_FOLDS_KEY, withSubPageFold, type LinkedSubPageGroup } from "@/modules/document-model/linked-sub-pages";
import { pageLocationHash } from "@/modules/ui/page-location";
import { shownPageIcon } from "@/modules/shared/page-kind-icon";

const stored = () => {
  try {
    return parseSubPageFolds(localStorage.getItem(SUBPAGE_FOLDS_KEY));
  } catch {
    return [];
  }
};

export function SubPageFold({
  foldKey,
  heading,
  count,
  level: Heading,
  children,
}: {
  foldKey: string;
  heading: string;
  count: number;
  // Below a page's title h2, in a record h3 as its other lists.
  level: "h2" | "h3";
  children: ReactNode;
}) {
  const t = useT();
  const bodyId = useId();
  const [folded, setFolded] = useState(() => stored().includes(foldKey));
  const toggle = () => {
    setFolded(!folded);
    try {
      localStorage.setItem(SUBPAGE_FOLDS_KEY, JSON.stringify(withSubPageFold(stored(), foldKey, !folded)));
    } catch {
      // Without storage the choice holds while the list is open.
    }
  };
  return (
    <section className="subpage-group" aria-label={heading}>
      <Heading>
        <button
          type="button"
          className="related-pages-toggle flex items-center gap-fixed-6 max-w-full -ml-fixed-6 whitespace-nowrap"
          aria-expanded={!folded}
          aria-controls={bodyId}
          title={folded ? t(`„${heading}“ aufklappen`, `Expand “${heading}”`) : t(`„${heading}“ einklappen`, `Collapse “${heading}”`)}
          onClick={toggle}
        >
          <CaretRight size={13} weight="bold" className="page-properties-caret" aria-hidden />
          <span className="related-pages-label [font-weight:500]">{heading}</span> <span className="related-pages-count">· {count}</span>
        </button>
      </Heading>
      <div id={bodyId} className="subpage-group-list" hidden={folded}>
        {children}
      </div>
    </section>
  );
}

export function LinkedSubPages({
  groups,
  place,
  level,
  onOpen,
}: {
  groups: LinkedSubPageGroup[];
  // Whose list it is (the database, or all pages): its folds are remembered together.
  place: string;
  level: "h2" | "h3";
  // As a relation cell opens a record.
  onOpen: (e: MouseEvent<HTMLAnchorElement>, pageId: string, rowId: string) => void;
}) {
  const t = useT();
  return groups.map((group) => (
    <SubPageFold key={`${place}:${group.id}`} foldKey={`${place}:${group.id}`} level={level} heading={group.name} count={group.records.length}>
      {group.records.map((r) => (
        <a key={r.id} href={pageLocationHash({ pageId: group.pageId, rowId: r.id })} className="linked-subpage" onClick={(e) => onOpen(e, group.pageId, r.id)}>
          <PageIcon name={shownPageIcon(r.icon, "record")} />
          <span>{r.title || t("Ohne Titel", "Untitled")}</span>
          <ArrowUpRight />
        </a>
      ))}
    </SubPageFold>
  ));
}
