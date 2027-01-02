import { useState } from "react";
import { ContextMenu } from "@/modules/ui/ui/context-menu";
import { openInWindow } from "@/modules/ui/native-app";
import { copyOrShow } from "@/modules/ui/ui/copy-refused";
import type { TreeDrag } from "./use-tree-drag";
import type { PageDataState } from "../shell-data/use-page-data";
import { ArrowSquareOut, Browsers, FileText, Link as LinkIcon, Star, CaretRight, CalendarDot } from "@phosphor-icons/react";
import type { Dispatch, SetStateAction } from "react";
import type { useT } from "@/modules/i18n/ui/i18n";
import type { Page, Bootstrap } from "@/modules/shared/types";
import type { Screen } from "../screen";
import type { useWorkspaceLayout } from "../use-workspace-layout";
import type { useFrameTabs } from "../frame-tabs";
import { type PageLocation, pageLocationHash } from "@/modules/ui/page-location";
import { useEditedTimes } from "@/modules/ui/ui/edited-times";
import { Collapse } from "@/modules/ui/ui/motion";
import { runWorkspaceAction } from "../background-tasks";
import { HeldKeyBadge } from "../held-keys";
import { favoriteNumber } from "@/modules/app-shell/workspace-shortcuts";
import { openModeOf } from "@/modules/settings-kit/open-place";
import { PageIcon, SIDEBAR_LIST_ICON } from "@/modules/ui/ui/ui";
import { PageMarks } from "@/modules/ui/ui/page-marks";
import { shownPageIcon } from "@/modules/document-model/page-link-icons";
import { browseHash } from "@/modules/ui/browse-location";
import { shownLimit, type SidebarSectionSort } from "@/modules/shared/sidebar-layout";
import { SidebarSectionPreview } from "./sidebar-section-preview";
import { SectionMenuButton, SectionOpenButton } from "./section-parts";

// `at`: its place in the manual order, which the favourite chord numbers.
type Favorite = ({ kind: "page"; p: Page; today: boolean } | { kind: "row"; row: NonNullable<Bootstrap["favoriteRows"]>[number] }) & { at: number };
export function FavoritesSection({
  inTab,
  groupFolded,
  t,
  foldGroup,
  favoritePageItems,
  screen,
  todayOpen,
  setMobile,
  openJournalToday,
  setPageMenu,
  pressMenu,
  pressOpen,
  act,
  notify,
  todayFavoriteLabel,
  pageId,
  tabs,
  openPage,
  boot,
  recordView,
  limit,
  sort,
}: {
  inTab: boolean;
  groupFolded: (group: "favorites" | "collections" | "chat") => boolean;
  t: ReturnType<typeof useT>;
  foldGroup: (group: "favorites" | "collections" | "chat", fold: boolean) => void;
  favoritePageItems: { p: Page; today: boolean }[];
  screen: Screen;
  todayOpen: (journalId: string) => boolean;
  setMobile: ReturnType<typeof useWorkspaceLayout>["setMobile"];
  openJournalToday: (journalId: string) => Promise<void>;
  setPageMenu: Dispatch<SetStateAction<{ page: Page; x: number; y: number; today?: boolean; favorite?: boolean; focusBack?: HTMLElement } | null>>;
  pressOpen: TreeDrag["pressOpen"];
  act: PageDataState["act"];
  notify: PageDataState["notify"];
  pressMenu: (p: Page, today?: boolean) => { onPointerDown: (e: React.PointerEvent) => void; onPointerMove: (e: React.PointerEvent) => void; onPointerUp: () => void; onPointerCancel: () => void; onMouseDownCapture: (e: React.MouseEvent) => void; onClickCapture: (e: React.MouseEvent) => void };
  todayFavoriteLabel: (journal: Page) => string;
  pageId: string | null;
  tabs: ReturnType<typeof useFrameTabs>;
  openPage: (id: string, target?: PageLocation, keepNav?: boolean) => Promise<void>;
  boot: Bootstrap;
  recordView: { rowId: string; title: string; icon: string; full: boolean } | null;
  // Show N (the sidebar's layout): entries listed above "View all".
  limit?: number;
  // Sort: "edited" lists the pages last edited first (records keep their
  // place after them); the chord's numbers stay those of the manual order.
  sort?: SidebarSectionSort;
}) {
  const favFolded = !inTab && groupFolded("favorites");
  useEditedTimes(sort === "edited" && !favFolded);
  // Page favourites and journals' "Heute" links (#537), then the favourite
  // records: one list, numbered for the favourite chord.
  const manual: Favorite[] = [
    ...favoritePageItems.map(({ p, today }) => ({ kind: "page" as const, p, today })),
    ...(boot.favoriteRows ?? []).map((row) => ({ kind: "row" as const, row })),
  ].map((item, at) => ({ ...item, at }));
  const edited = (item: Favorite) => (item.kind === "page" ? item.p.updated_at : "");
  const rank = (item: Favorite) => (item.kind === "row" ? 1 : 0);
  const items = sort === "edited" ? [...manual].sort((a, b) => rank(a) - rank(b) || edited(b).localeCompare(edited(a)) || a.at - b.at) : manual;
  // The open place stays listed past the limit, and so do favourite records
  // and journals' "Heute" links: the page browser (#browse/favorites, "View
  // all") lists only page favourites.
  const kept = (item: Favorite) => item.kind === "row" || item.today || open(item);
  const open = (item: Favorite) =>
    screen === "page" &&
    (item.kind === "row"
      ? !!recordView?.full && recordView.rowId === item.row.rowId && pageId === item.row.pageId
      : item.today
        ? todayOpen(item.p.id)
        : pageId === item.p.id);
  const [favoriteRowMenu, setFavoriteRowMenu] = useState<{ row: NonNullable<Bootstrap["favoriteRows"]>[number]; x: number; y: number } | null>(null);
  function favoriteRowMenuView({ row, x, y }: NonNullable<typeof favoriteRowMenu>): React.ReactNode {
    const hash = pageLocationHash({ pageId: row.pageId, rowId: row.rowId, full: true });
    const address = `${location.origin}${location.pathname}`;
    const inWindow = openInWindow();
    return (
      <ContextMenu
        x={x}
        y={y}
        label={t(`Aktionen für ${row.title}`, `Actions for ${row.title}`)}
        onClose={() => setFavoriteRowMenu(null)}
        items={[
          {
            icon: <FileText />,
            label: t("Öffnen", "Open"),
            run: () => {
              setMobile(false);
              location.hash = hash;
            },
          },
          { icon: <Star />, label: t("Aus Favoriten entfernen", "Remove from favourites"), run: () => runWorkspaceAction(act({ action: "favorite.row", pageId: row.pageId, rowId: row.rowId, value: false })) },
          {
            icon: <LinkIcon />,
            label: t("Link kopieren", "Copy link"),
            run: async () => {
              if (await copyOrShow(`${address}${pageLocationHash({ pageId: row.pageId, rowId: row.rowId })}`)) notify(t("Link kopiert", "Link copied"));
            },
          },
          "separator",
          inWindow
            ? { icon: <ArrowSquareOut />, label: t("In neuem Fenster öffnen", "Open in new window"), run: () => inWindow(`${address}${hash}`) }
            : {
                icon: <ArrowSquareOut />,
                label: tabs.on ? t("In neuem Browser-Tab öffnen", "Open in new browser tab") : t("In neuem Tab öffnen", "Open in new tab"),
                run: () => { window.open(`${address}${hash}`, "_blank", "noopener"); },
              },
          ...(tabs.on ? [{ icon: <Browsers />, label: t("In neuem Tab öffnen", "Open in new tab"), run: () => { tabs.openPlace(hash.slice(1), "tab"); } }] : []),
        ]}
      />
    );
  }
  return (
    <>
      {favoriteRowMenu && favoriteRowMenuView(favoriteRowMenu)}
    <section
      className={`nav-section favorites-section${favFolded ? " space-collapsed" : ""}`}
      aria-label={t("Favoriten", "Favourites")}
    >
      <div className="nav-section-title">
        {inTab ? (
          <h2 className="space-toggle chat-nav-tab-title">
            <span className="space-name">{t("Favoriten", "Favourites")}</span>
          </h2>
        ) : (
          <button
            type="button"
            className="space-toggle"
            aria-expanded={!favFolded}
            aria-controls="favorites-list"
            onClick={() => foldGroup("favorites", !favFolded)}
          >
            <CaretRight size={10} className="space-caret" aria-hidden="true" />
            <span className="space-name">{t("Favoriten", "Favourites")}</span>
          </button>
        )}
        <span className="nav-section-tools">
          <SectionOpenButton
            label={t("Favoriten", "Favourites")}
            onOpen={() => {
              setMobile(false);
              location.hash = browseHash({ tab: "favorites" });
            }}
          />
          <SectionMenuButton />
        </span>
      </div>
      <Collapse open={!favFolded} className="space-tree">
      {!favFolded ? (
      <div id="favorites-list">
      <SidebarSectionPreview
        items={items}
        limit={shownLimit(limit)}
        keep={kept}
        itemKey={(item) => (item.kind === "row" ? `row:${item.row.rowId}` : item.today ? `today:${item.p.id}` : item.p.id)}
        onViewAll={() => {
          setMobile(false);
          location.hash = browseHash({ tab: "favorites" });
        }}
        renderItem={(item) => {
          if (item.kind === "row") {
            // Favourite records open as pages of their own (#231), by
            // a real link: ⌘/Ctrl or the middle button open a new tab.
            const f = item.row;
            const target = { pageId: f.pageId, rowId: f.rowId, full: true };
            return (
              <a
                className={`favorite-nav flex justify-start${open(item) ? " selected" : ""}`}
                aria-current={open(item) ? "page" : undefined}
                href={pageLocationHash(target)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  setFavoriteRowMenu({ row: f, x: e.clientX || box.left, y: e.clientY || box.bottom });
                }}
                {...pressOpen((x, y) => setFavoriteRowMenu({ row: f, x, y }))}
                aria-label={t(`Eintrag ${f.title}`, `Record ${f.title}`)}
                // The address opens it (the hash route); the drawer closes.
                onClick={() => setMobile(false)}
              >
                <PageIcon name={shownPageIcon(f.icon, "document")} size={SIDEBAR_LIST_ICON} />
                <span>{f.title}</span>
                <HeldKeyBadge chord="favorites" number={favoriteNumber(item.at)} />
              </a>
            );
          }
          const { p, today } = item;
          return today ? (
            <button
              className={`favorite-nav flex justify-start today-favorite ${open(item) ? "selected" : ""}`}
              aria-current={open(item) ? "page" : undefined}
              data-today-favorite={p.id}
              onClick={() => {
                setMobile(false);
                runWorkspaceAction(openJournalToday(p.id));
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setPageMenu({ page: p, x: e.clientX, y: e.clientY, favorite: true, focusBack: e.currentTarget, today: true });
              }}
              {...pressMenu(p, true)}
            >
              <CalendarDot size={16} aria-hidden="true" />
              <span>{todayFavoriteLabel(p)}</span>
              <HeldKeyBadge chord="favorites" number={favoriteNumber(item.at)} />
            </button>
          ) : (
            <button
              className={`favorite-nav flex justify-start ${open(item) ? "selected" : ""}`}
              aria-current={open(item) ? "page" : undefined}
              data-prefetch-page={p.id}
              data-open-place=""
              onClick={(e) => {
                if (tabs.on && tabs.openPlace(`page=${p.id}`, openModeOf(e))) return;
                runWorkspaceAction(openPage(p.id));
              }}
              onAuxClick={(e) => {
                if (e.button !== 1 || !tabs.on) return;
                e.preventDefault();
                tabs.openPlace(`page=${p.id}`, openModeOf(e));
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setPageMenu({ page: p, x: e.clientX, y: e.clientY, favorite: true, focusBack: e.currentTarget });
              }}
              {...pressMenu(p)}
            >
              <PageIcon name={shownPageIcon(p.icon, p.kind)} size={SIDEBAR_LIST_ICON} />
              <span>{p.title}</span>
              {/* Locked and protected as in the page tree (#1007). */}
              <PageMarks page={p} />
              <HeldKeyBadge chord="favorites" number={favoriteNumber(item.at)} />
            </button>
          );
        }}
      />
      </div>
      ) : null}
      </Collapse>
    </section>
    </>
  );
}
