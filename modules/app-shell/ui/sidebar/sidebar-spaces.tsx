import { copyOrShow } from "@/modules/ui/ui/copy-refused";
// The pages of the sidebar (moved out of shell-sidebar.tsx, unchanged):
// the always-shown filter above the lists (#1082) and the spaces section –
// the selection bar, a focused branch (#318), every space with its tree and
// tools, the live region and "Bereich hinzufügen". Rendered through the
// sections of the person's layout (sidebar-home.tsx).
import { useContext, useState } from "react";
import { elementOf, nodeOf } from "@/modules/ui/dom-target";
import { safeCollisionPadding } from "@/modules/ui/ui/safe-area";
import { SpaceIcon } from "@/modules/workspaces/ui/space-appearance";
import { libraryHash } from "@/modules/document-model/library";
import { CaretRight, Plus, DotsThree, Lock, FunnelSimple, Books, LockKey } from "@phosphor-icons/react";
import { dropSpace, moveSpaceBy } from "@/modules/workspaces/space-moves";
import { Collapse } from "@/modules/ui/ui/motion";
import { SpaceMenu } from "../lazy-views";
import { childSpaces, rootSpaces, subspaceHash } from "@/modules/workspaces/subspace-tree";
import { carriesFiles } from "@/modules/files/file-page-uploads";
import { takeDropped } from "@/modules/files/dropped-files";
import { canPickFolders } from "@/modules/folders/folder-client";
import { shownLimit } from "@/modules/shared/sidebar-layout";
import { browseHash } from "@/modules/ui/browse-location";
import { SectionMenuContext, ViewAllRow } from "./section-parts";
import { openSidebarCustomize } from "./sidebar-customize";
import { closePagesFilter, openPagesFilter, useShowPagesFilter } from "./pages-filter";
import { deviceOffline } from "@/modules/ui/ui/ui";
import { runWorkspaceAction } from "../background-tasks";
import { PageSelectionBar } from "../page-selection/page-selection-bar";
import type { ShellModel } from "../shell-model";

// The filter field: sticky at the top of the list, it narrows the tree to
// matching pages and hides the other sections while it holds text.
export function SidebarPagesFilter({ shell }: { shell: ShellModel }) {
  "use no memo";
  const { env, spaceTree, treeBranchState, treeUi } = shell;
  const { t } = env;
  const { filterMatches } = spaceTree;
  const { branchPage } = treeBranchState;
  const { setTreeFilter, treeFilter } = treeUi;
  const opened = useShowPagesFilter();
  const phone = !!shell.sidebarModel.chipNav;
  // Folded unless asked for (or holding text); the phone's drawer keeps it.
  if (!phone && !opened && !treeFilter) return null;
  return (
    <>
      <div className="tree-filter position-sticky top-[0] z-4 flex items-center gap-fixed-7 p-[0_theme(--spacing-fixed-9)] text-muted-foreground [box-shadow:0_theme(--spacing-fixed-6)_theme(--spacing-fixed-8)_calc(-1*theme(--spacing-fixed-6))_var(--sidebar)]" id="sidebar-filter">
        <FunnelSimple size={14} aria-hidden="true" />
        <input
          type="search"
          value={treeFilter}
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- "Filter pages" opened the field to type in it
          autoFocus={opened}
          onChange={(e) => setTreeFilter(e.target.value)}
          onBlur={(e) => {
            // Folding moves the rows below up: a click on one of them (View
            // all, a page) would land on the next. Only focus leaving the
            // sidebar folds an empty field; Escape folds it at once.
            if (!e.currentTarget.value && !e.currentTarget.closest("aside")?.contains(nodeOf(e.relatedTarget))) closePagesFilter();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            e.stopPropagation();
            setTreeFilter("");
            closePagesFilter();
            // Done filtering: leave the field (phones close the keyboard).
            e.currentTarget.blur();
          }}
          placeholder={t("Seiten filtern", "Filter pages")}
          aria-label={t("Seiten filtern", "Filter pages")}
        />
      </div>
    {filterMatches && !filterMatches.size && !branchPage && (
      <p className="sidebar-empty pl-fixed-25 tree-filter-empty block m-[theme(--spacing-fixed-4)_0_theme(--spacing-fixed-10)]">{t("Keine Seite heißt so.", "No page has that name.")}</p>
    )}
    </>
  );
}

// `only`: one space as a section of its own (the layout's "space"), without
// the selection bar and "Bereich hinzufügen"; it shows the focused branch
// `branch`: this list shows the focused branch (sidebar-home.tsx `useBranchHost`).
// `exclude`: spaces shown as sections of their own, left out here.
// `limit` (Show N): how many top-level pages each space lists above "View
// all", which opens the space in the page browser (#browse/all/<space>);
// unfolded pages show their sub-pages whole, and the filter shows every match.
// `among`: only these spaces (the layout's Private and Shared), like `only`
// without the selection bar and "Bereich hinzufügen".
export function SidebarSpaces({ shell, only, among, exclude, limit, branch }: { shell: ShellModel; only?: string; among?: ReadonlySet<string>; exclude?: ReadonlySet<string>; limit?: number; branch?: boolean }) {
  "use no memo";
  const openSectionMenu = useContext(SectionMenuContext);
  const [menuSpace, setMenuSpace] = useState<{ id: string; x: number; y: number; button: boolean } | null>(null);
  const { addPageFlow, core, dialogs, docListPlace, env, frames, offlineSetup, pageSelection, places, selection, spaceOrder: spaceOrderState, spaceTree, treeBranchState, treeFolds, treeUi, view } = shell;
  const { addPage, createLibraryPage, fileDrop, pickFilePages, pickFolderTree, setFileDrop, subPageCreator, uploadFilePages } = addPageFlow;
  const { boot, screen } = core;
  const { setContentManager, setNewSpace, setSpaceExport, setSpacePublish, setSpaceKeys, setSpaceManager } = dialogs;
  const { showDocList } = docListPlace;
  const { t } = env;
  const { setMobile } = frames;
  const { offlineKeep } = offlineSetup;
  const { bulkPages, clearSelection, previewTops, selectionMenuItems, tooManyPages } = pageSelection;
  const { libraryPlace, setNewSubspace } = places;
  const { bulkBusy, selectedPages, selecting, setBulkAsRecords, setBulkDialog, setBulkTarget, setSelecting } = selection;
  const { canReorderSpaces, reorderSpaces, setSpaceDrop, spaceDrop, spaceMoveNote } = spaceOrderState;
  const { filterMatches, previewCut, previewLevel, spaceMatches, subspaceRows, tree, treeBranchView, treeStop } = spaceTree;
  const { branchPage, foldAll } = treeBranchState;
  const { foldSpace, folds } = treeFolds;
  const { branchNote } = treeUi;
  const { activePages, canCreate, writesIn } = view;
  const { featureShown } = shell.prefs;
  const listed = branchPage ? [] : rootSpaces(boot.spaces).filter((space) => (only ? space.id === only : !exclude?.has(space.id) && (!among || among.has(space.id))) && spaceMatches(space.id));
  const whole = !only && !among;
  const pageLimit = shownLimit(limit);
  return (
    <>
    {whole && (
    <PageSelectionBar
      safePadding={safeCollisionPadding()}
      selecting={selecting}
      selectedPages={selectedPages}
      t={t}
      clearSelection={clearSelection}
      tooManyPages={tooManyPages}
      bulkBusy={bulkBusy}
      setBulkTarget={setBulkTarget}
      setBulkAsRecords={setBulkAsRecords}
      setBulkDialog={setBulkDialog}
      bulkPages={bulkPages}
      selectionMenuItems={selectionMenuItems}
    />
    )}
    {branch && branchPage && treeBranchView(branchPage)}
    {listed.map((space) => {
        // While filtering every space with a match stays open.
        // A library (#329) starts folded, with "Bibliothek öffnen" below its name.
        const library = !!space.library,
          folded = library ? !folds.has(`so:${space.id}`) : folds.has(`s:${space.id}`),
          spaceClosed = !filterMatches && folded,
          spaceOrder = rootSpaces(boot.spaces).map((s) => s.id),
          reorderable = canReorderSpaces && !filterMatches,
          manage = view.manageableSpaces.has(space.id) || boot.workspace.role === "owner" || (canCreate && space.owner_id === boot.user.id),
          place = library ? libraryHash(space.id) : subspaceHash(space.id),
          stop = treeStop(space.id),
          shownTop = previewLevel(space.id, pageLimit, stop);
        const menuAt = (x: number, y: number, button = false) => setMenuSpace({ id: space.id, x, y, button });
        const hold = shell.treeDrag.pressOpen(menuAt);
        const writes = writesIn(space.id);
        const foldLabel = spaceClosed ? t(`${space.name} aufklappen`, `Expand ${space.name}`) : t(`${space.name} zuklappen`, `Collapse ${space.name}`);
        const spaceName = (
          <>
            {library && !space.icon ? <Books size={16} aria-hidden /> : <SpaceIcon icon={space.icon} color={space.icon_color} />}
            {space.encrypted ? (
              <LockKey size={12} weight="fill" className="e2ee-space-icon" aria-label={t("Verschlüsselter Bereich", "Encrypted space")} />
            ) : space.visibility === "private" && (
              <Lock size={12} aria-label={t("Privater Bereich", "Private space")} />
            )}{" "}
            <span className="space-name" title={space.name}>
              {space.name}
            </span>
          </>
        );
        // A Shift range selects only the pages listed here (use-page-selection.tsx).
        if (shownTop) previewTops.current.set(space.id, new Set(shownTop.map((p) => p.id)));
        else previewTops.current.delete(space.id);
        return (
      <section
        className={`nav-section${spaceDrop?.id === space.id ? ` space-drop-${spaceDrop.placement}` : ""}${spaceClosed ? " space-collapsed" : ""}${fileDrop === `s:${space.id}` ? " space-file-drop" : ""}`}
        key={space.id}
        data-space-id={space.id}
        onDragOver={(e) => {
          // Files from the computer (#569): pages at the top level.
          if (carriesFiles(e.dataTransfer.types)) {
            if (!writesIn(space.id)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
            if (fileDrop !== `s:${space.id}`) setFileDrop(`s:${space.id}`);
            return;
          }
          if (!reorderable || !e.dataTransfer.types.includes("application/x-flowplan-space")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          const rect = e.currentTarget.getBoundingClientRect();
          const placement = e.clientY - rect.top < rect.height / 2 ? "before" : "after";
          if (spaceDrop?.id !== space.id || spaceDrop.placement !== placement) setSpaceDrop({ id: space.id, placement });
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(nodeOf(e.relatedTarget))) {
            setSpaceDrop((d) => (d?.id === space.id ? null : d));
            setFileDrop((d) => (d === `s:${space.id}` ? null : d));
          }
        }}
        onDrop={(e) => {
          if (carriesFiles(e.dataTransfer.types)) {
            e.preventDefault();
            e.stopPropagation();
            setFileDrop(null);
            if (writesIn(space.id)) uploadFilePages(takeDropped(e.dataTransfer), space.id, null);
            return;
          }
          const source = e.dataTransfer.getData("application/x-flowplan-space");
          if (!source) return;
          e.preventDefault();
          e.stopPropagation();
          const placement = spaceDrop?.id === space.id ? spaceDrop.placement : "before";
          setSpaceDrop(null);
          runWorkspaceAction(reorderSpaces(dropSpace(spaceOrder, source, space.id, placement), source));
        }}
      >
        <div
          className="nav-section-title"
          data-drop-space={space.id}
          draggable={reorderable && !env.coarsePointer}
          onContextMenu={(e) => {
            if (elementOf(e.target)?.closest(".nav-section-tools")) return;
            e.preventDefault();
            menuAt(e.clientX, e.clientY);
          }}
          onKeyDown={(e) => {
            if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
            e.preventDefault();
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            menuAt(box.left, box.bottom);
          }}
          {...hold}
          onPointerDown={(event) => {
            if (event.pointerType === "touch") event.stopPropagation();
            hold.onPointerDown(event);
          }}
          onDragStart={(e) => {
            if (!reorderable || elementOf(e.target)?.closest(".nav-section-tools")) {
              e.preventDefault();
              return;
            }
            e.dataTransfer.setData("application/x-flowplan-space", space.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          onDragEnd={() => setSpaceDrop(null)}
        >
          <button
            type="button"
            className={library ? "space-toggle space-fold min-w-0 flex-none w-fixed-22 pointer-coarse:w-11" : "space-toggle"}
            aria-label={library ? foldLabel : undefined}
            aria-expanded={!spaceClosed}
            aria-controls={`space-tree-${space.id}`}
            title={foldLabel}
            onClick={() => foldSpace(space.id, !folded)}
          >
            <CaretRight size={10} className="space-caret" aria-hidden="true" />
            {!library && spaceName}
          </button>
          {library && (
            <a
              className={`space-toggle space-open no-underline${screen === "library" && libraryPlace?.spaceId === space.id ? " selected" : ""}`}
              href={`#${place}`}
              draggable={false}
              aria-current={screen === "library" && libraryPlace?.spaceId === space.id && !libraryPlace.bookId ? "page" : undefined}
              onClick={() => setMobile(false)}
            >
              {spaceName}
            </a>
          )}
          {/* The tools wrap under a long name instead of squeezing it; Export
              is in the … menu (#674), one icon fewer to wrap. */}
          <span className="nav-section-tools" data-space-tools={space.id}>
            {space.encrypted ? (
              <button
                className="icon-button"
                title={t(`Mitglieder und Schlüssel von ${space.name}`, `Members and keys of ${space.name}`)}
                aria-label={t(`Mitglieder und Schlüssel von ${space.name}`, `Members and keys of ${space.name}`)}
                onClick={() => setSpaceKeys(space.id)}
              >
                <LockKey size={14} />
              </button>
            ) : null}
            {writesIn(space.id) && (
              <button
                className="icon-button"
                title={t(`Seite in ${space.name} hinzufügen`, `Add page in ${space.name}`)}
                // An untitled page at once, opened with its title focused;
                // Alt+click asks for the kind first.
                onClick={(e) => {
                  if (e.altKey || deviceOffline()) return addPage("document", null, space.id);
                  runWorkspaceAction(
                    createLibraryPage(space.id, null, t("Ohne Titel", "Untitled")).then((id) => {
                      if (id) subPageCreator.open(id, null);
                    }),
                  );
                }}
              >
                <Plus size={14} />
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              data-space-menu={space.id}
              aria-label={t(`Bereich ${space.name} verwalten`, `Manage space ${space.name}`)}
              aria-haspopup="menu"
              aria-expanded={menuSpace?.id === space.id}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                if (menuSpace?.id === space.id) setMenuSpace(null);
                else menuAt(box.left, box.bottom, true);
              }}
            >
              <DotsThree size={16} />
            </button>
          </span>
        </div>
        {menuSpace?.id === space.id && (
          <SpaceMenu
            key={`${space.id}:${menuSpace.x}:${menuSpace.y}`}
            sheet={env.sheetMenus}
            id={space.id}
            name={space.name}
            x={menuSpace.x}
            y={menuSpace.y}
            place={reorderable && spaceOrder.length > 1 ? { at: spaceOrder.indexOf(space.id), of: spaceOrder.length } : null}
            offline={offlineKeep.enabled ? { kept: offlineKeep.kept({ kind: "space", id: space.id }), encrypted: !!space.encrypted } : undefined}
            onOpen={() => { setMobile(false); location.hash = place; }}
            onSettings={manage ? () => setSpaceManager({ space }) : undefined}
            onNewPage={writes ? () => addPage("document", null, space.id) : undefined}
            onNewSubspace={writes && !space.encrypted ? () => setNewSubspace({ id: space.id, name: space.name }) : undefined}
            onMove={(delta) => runWorkspaceAction(reorderSpaces(moveSpaceBy(spaceOrder, space.id, delta), space.id))}
            onCopyLink={async () => {
              if (await copyOrShow(`${location.origin}${location.pathname}#${place}`)) core.notify(t("Link kopiert", "Link copied"));
            }}
            selection={canCreate ? { active: selecting, toggle: () => selecting ? clearSelection() : setSelecting(true) } : undefined}
            onFilter={openPagesFilter}
            onBrowse={() => { setMobile(false); location.hash = browseHash({ tab: "all", spaceId: space.id }); }}
            onFold={(open) => foldAll(space.id, open)}
            onShowAll={() => showDocList({ kind: "space", id: space.id })}
            onArchive={() => setContentManager({ spaceId: space.id, filter: "archived", archiveOnly: true })}
            onUpkeep={manage ? () => setContentManager({ spaceId: space.id }) : undefined}
            onUploadFile={writes ? () => pickFilePages(space.id, null) : undefined}
            onUploadFolder={writes && canPickFolders() && featureShown("folders") ? () => pickFolderTree(space.id) : undefined}
            onOffline={(keep) => runWorkspaceAction(offlineKeep.toggle({ kind: "space", id: space.id }, keep))}
            onExport={space.encrypted ? undefined : () => setSpaceExport(space.id)}
            onPublish={!space.encrypted && writes && featureShown("publishing") ? () => setSpacePublish(space.id) : undefined}
            onSectionMenu={openSectionMenu ? () => setTimeout(() => {
              const tools = document.querySelector<HTMLElement>(`[data-space-tools="${CSS.escape(space.id)}"]`);
              if (tools) openSectionMenu(tools);
            }) : undefined}
            onCustomize={openSidebarCustomize}
            onDelete={manage ? () => setSpaceManager({ space, remove: true }) : undefined}
            onClose={() => setMenuSpace(null)}
            onRestoreFocus={() => requestAnimationFrame(() => {
              if (document.activeElement && document.activeElement !== document.body) return;
              const trigger = document.querySelector<HTMLElement>(`[data-space-menu="${CSS.escape(space.id)}"]`);
              const target = menuSpace.button ? trigger : trigger?.closest(".nav-section-title")?.querySelector<HTMLElement>(".space-toggle");
              target?.focus();
            })}
          />
        )}
        {/* Folding keeps the tree mounted only while open. */}
        <Collapse open={!spaceClosed} className="space-tree">
          {!spaceClosed ? (
            <div id={`space-tree-${space.id}`}>
              <div role="tree" aria-multiselectable={selecting || selectedPages.length > 0 || undefined} aria-label={t(`Seiten in ${space.name}`, `Pages in ${space.name}`)}>
                {tree(null, space.id, 0, stop, 0, pageLimit)}
                {subspaceRows(space.id, 0, stop, pageLimit)}
              </div>
              {previewCut(space.id, pageLimit, stop) && (
                <ViewAllRow
                  label={t(`Alle anzeigen: Seiten in ${space.name}`, `View all: pages in ${space.name}`)}
                  onClick={() => {
                    setMobile(false);
                    location.hash = browseHash({ tab: "all", spaceId: space.id });
                  }}
                />
              )}
              {!activePages.some((p) => p.space_id === space.id) && !childSpaces(boot.spaces, space.id).length && (
                <span className="sidebar-empty pl-fixed-25" data-drop-space={space.id}>{t("Noch keine Seiten", "No pages yet")}</span>
              )}
            </div>
          ) : null}
        </Collapse>
      </section>
        );
      })}
    {/* One live region for the sidebar: a moved space or a focused branch. */}
    {whole && (
    <p className="sr-only" role="status" aria-live="polite">
      {branchNote || spaceMoveNote}
    </p>
    )}
    {whole && canCreate && !branchPage && (
      <button className="add-space" onClick={() => setNewSpace(true)}>
        <Plus size={15} />
        {t("Bereich hinzufügen", "Add space")}
      </button>
    )}
    </>
  );
}
