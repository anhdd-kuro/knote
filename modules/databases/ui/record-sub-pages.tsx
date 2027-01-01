"use client";
// "Unterseiten" of a record (#231): below the record's document (or above
// it, as the record layout says, #449), in its dialog and on its page – the pages that sit below the record
// (pages.parent_row_id, modules/databases/record-pages.ts), a way to add one, and a drop
// zone for pages dragged from the sidebar.
import type { Hosts } from "@/modules/ui/host-slots";
import { databaseError } from "./database-action";
import { useState, type ComponentProps } from "react";
import { ArrowUpRight, Plus } from "@phosphor-icons/react";
import { pageLocationHash } from "@/modules/ui/page-location";
import { shownPageIcon } from "@/modules/document-model/page-link-icons";
import type { RecordSubPagesPlace } from "@/modules/database-model/record-layout";
import type { Field, Page, Row } from "@/modules/shared/types";
import { listedSubPages } from "@/modules/ui/linked-pages";
import { linkedSubPageGroups } from "@/modules/document-model/linked-sub-pages";
import { documentKey, useDocumentLinks, useSubpageList } from "@/modules/ui/page-layout-prefs-client";
import { useT } from "@/modules/i18n/ui/i18n";
import { LinkedSubPages, SubPageFold } from "@/modules/document-model/ui/linked-sub-pages";
import { subPageCreator } from "@/modules/ui/ui/sub-page-create";
import { PageIcon } from "@/modules/ui/ui/ui";

export function RecordSubPages({
  database,
  rowId,
  pages,
  linkedOf,
  editable,
  mutate,
  onError,
  place = "bottom",
}: {
  database: Page;
  rowId: string;
  pages: Page[];
  // For the records of its relations that show here too (#2013).
  linkedOf: { fields: Field[]; cells: Row["cells"]; related: Record<string, Row[]>; onOpen: ComponentProps<typeof LinkedSubPages>["onOpen"] };
  editable: boolean;
  mutate: Parameters<Hosts["databaseView"]["default"]>[0]["mutate"];
  onError: (message: string) => void;
  // Above the document an empty list shows only the add action, no heading.
  place?: RecordSubPagesPlace;
}) {
  const t = useT();
  const [dropping, setDropping] = useState(false);
  // "Unterseiten-Liste" (#1283, modules/shared/page-layout-prefs.ts): by default
  // without the pages the record's content already links, mentions or
  // embeds (a sub-pages block there lists the database's pages, not these).
  const pref = useSubpageList();
  const linked = useDocumentLinks(documentKey(database.id, rowId));
  const all = pages
    .filter((p) => p.parent_id === database.id && p.parent_row_id === rowId && !p.deleted_at)
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const children = listedSubPages(all, pref, { ids: linked.ids, all: false });
  const groups = linkedSubPageGroups(linkedOf.fields, linkedOf.cells, linkedOf.related, pref, linked);
  const changed = () => window.dispatchEvent(new Event("flowplan:pages-changed"));
  // The same "New page" dialog as below a page: every page type and the templates.
  const add = () => subPageCreator()?.ask(database.id, rowId, database.space_id);
  async function moveHere(source: string) {
    if (source === database.id) return;
    try {
      await mutate({ action: "page.move", pageId: source, targetId: database.id, placement: "inside", parentRowId: rowId, meta: "auto" });
      changed();
    } catch (e) {
      onError(databaseError(e));
    }
  }
  if (!children.length && !groups.length && !editable) return null;
  // Above the document an empty list shows only the add action; so does one
  // whose pages the content all links already (#1283).
  const bare = !children.length && (place === "top" || all.length > 0 || !editable);
  const heading = t("Unterseiten", "Sub-pages");
  // A heading to fold them once linked records follow (#2013).
  const folds = groups.length > 0 && children.length > 0;
  const list = children.map((p) => (
    <a key={p.id} href={pageLocationHash({ pageId: p.id })} className="record-subpage">
      <PageIcon name={shownPageIcon(p.icon, p.kind)} />
      {p.title || t("Ohne Titel", "Untitled")}
      <ArrowUpRight />
    </a>
  ));
  return (
    <section
      className={`record-subpages rounded-[theme(--spacing-fixed-8)]${place === "top" ? " at-top" : ""}${bare ? " empty" : ""}${dropping ? " dropping" : ""}`}
      // Folding, the list inside has the name.
      aria-label={folds ? undefined : heading}
      onDragOver={(e) => {
        if (!editable || !e.dataTransfer.types.includes("application/x-flowplan-page")) return;
        e.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDropping(false);
      }}
      onDrop={(e) => {
        const source = e.dataTransfer.getData("application/x-flowplan-page");
        if (!editable || !source) return;
        e.preventDefault();
        setDropping(false);
        return moveHere(source);
      }}
    >
      {!bare && !folds && <h3>{heading}</h3>}
      <div className="subpages">
        {folds ? (
          <SubPageFold foldKey={`${database.id}:`} level="h3" heading={heading} count={children.length}>
            {list}
          </SubPageFold>
        ) : (
          list
        )}
        {editable && (
          <button type="button" className="text-button" onClick={add}>
            <Plus size={16} />
            {t("Unterseite hinzufügen", "Add sub-page")}
          </button>
        )}
        <LinkedSubPages groups={groups} place={database.id} level="h3" onOpen={linkedOf.onOpen} />
      </div>
      {editable && dropping && <p className="muted small">{t("Loslassen, um die Seite unter diesen Eintrag zu verschieben.", "Drop to move the page below this record.")}</p>}
    </section>
  );
}
