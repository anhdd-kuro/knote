import { showToast, showUndo } from "@/modules/ui/ui/toast";
import { z } from "zod";
import { FindInPage } from "../find-in-page";
import { AppPromo } from "@/modules/mobile/ui/app-promo";
import { setKeymapOverrides, setSingleKeys, type KeymapOverrides } from "@/modules/ui/keymap";
import { MarketplaceReceiver } from "@/modules/editor-kit/ui/marketplace";
import { api } from "@/modules/ui/ui/ui";
import { spaceAncestors, subspaceHash } from "@/modules/workspaces/subspace-tree";
import { PrintDialogHost } from "@/modules/import-export/ui/print-dialog";
import { meetingHash } from "@/modules/shared/meeting-rules";
import { SIDE_DOCK_ROOT } from "@/modules/ui/side-panel";
import { WhatsNew } from "@/modules/admin/ui/whats-new";
// Calls (#952): the call screen's place.
import { CallHost } from "@/modules/calls/ui/call-host";
import { CommandPalette, KeyboardShortcuts, SpacePublishDialog, SpaceExportDialog, SubspaceCreate, ContentManager, Onboarding, SetupLinkDialog, OfflineOfferPrompt, AskPanel, SpaceManager, ChatNewDialogs, MeetingWizard, CalendarWizard, FlowletImport } from "../lazy-views";
import { runWorkspaceAction, refreshFailed } from "../background-tasks";
import { BulkMoveDialog } from "../page-selection/bulk-move-dialog";
import type { ShellModel } from "../shell-model";
import type { Bootstrap, Space } from "@/modules/shared/types";
const runCommand = (body: Parameters<typeof api>[1]) => api("/api/command", body);
// No record parents in the bootstrap: one empty list, so lookups over it
// stay cached (modules/document-model/page-path.ts).
const NO_RECORD_PARENTS: NonNullable<Bootstrap["recordParents"]> = [];
export function WorkspaceDialogs({ shell }: { shell: ShellModel }) {
  "use no memo";
  const { addPageFlow, addressNav, commands, core, dialogs, env, frames, journalDay, navigation, offlineSetup, pageOpening, pageSelection, pageView, paletteHandle, places, prefs, selection, shortcutState, sidePanels, sidebarPlaces, sidebarTabState, startChecklist, treeFolds, view } = shell;
  const { createNamedPage, namedPageSpace } = addPageFlow;
  const { switchWorkspace } = addressNav;
  const { canAsk, openPaletteHit, paletteCommands, runPaletteCommand } = commands;
  const { act, boot, data, mutate, notifyError, refresh, screen, setBoot, signedOut } = core;
  const { ask, contentManager, find, firstIntro, firstSession, focusMode, onboarding, onboardingStep, setAsk, setContentManager, setFind, setFirstIntro, setOnboarding, setOnboardingStep, setSetupCode, setSpaceExport, setSpacePublish, setSpaceManager, setupCode, spaceExport, spacePublish, spaceManager } = dialogs;
  const { clock, phone, t } = env;
  const { askPinned, askWidth, setAskPinned, setAskWidth, tabs } = frames;
  const { workspaceHasJournal } = journalDay;
  const { newCollection } = navigation;
  const { desktopOfflineAsk, offlineKeep, setDesktopOfflineAsk } = offlineSetup;
  const { openPage } = pageOpening;
  const { bulkIntoDatabase, bulkSearch, bulkTargets, submitBulkMove } = pageSelection;
  const { mayEdit } = pageView;
  const { attachPalette, paletteMounted } = paletteHandle;
  const { connectingCalendar, newChat, newSubspace, planning, setCollectionDraft, setConnectingCalendar, setNewChat, setNewSubspace, setPlanning } = places;
  const { chooseTheme, theme, uiAi } = prefs;
  const { bulkAsRecords, bulkBusy, bulkDialog, bulkTarget, selectedPages, setBulkAsRecords, setBulkDialog, setBulkTarget } = selection;
  const { setShortcuts, shortcutsMounted, shortcuts } = shortcutState;
  const { askMounted, openAsk } = sidePanels;
  const { calendarTargets, chatCtx, meetingCtx } = sidebarPlaces;
  const { chatShown, mayPlanMeetings } = sidebarTabState;
  const { onPaletteOpened } = startChecklist;
  const { folds } = treeFolds;
  const { activePages, manageableSpaces } = view;
  const spaceMoved = (space: Space, to: { id: string | null; name: string }, back: boolean, restorePrivateAt?: number) => {
    const reveal = (parentId: string | null | undefined) => {
      const parent = boot.spaces.find((sp) => sp.id === parentId);
      if (!parent) return;
      const chain = [parent, ...spaceAncestors(boot.spaces, parent)];
      folds.change(Object.fromEntries(chain.map((sp) => (sp.parent_id ? [`so:${sp.id}`, true] : [`s:${sp.id}`, false]))));
    };
    reveal(to.id);
    const text = to.id ? t(`„${space.name}“ liegt jetzt in „${to.name}“.`, `“${space.name}” is now in “${to.name}”.`) : t(`„${space.name}“ liegt jetzt auf der obersten Ebene.`, `“${space.name}” is now at the top level.`);
    if (!back) { showToast({ text }); return; }
    showUndo(text, async () => {
      if (await act({
        action: "space.move",
        workspaceId: boot.workspace.id,
        spaceId: space.id,
        parentId: space.parent_id ?? null,
        ...(restorePrivateAt !== undefined && { changeAccess: { version: restorePrivateAt, visibility: "private" } }),
      })) reveal(space.parent_id);
    });
  };
  return (
    <>
      {newChat && <ChatNewDialogs ctx={chatCtx} kind={newChat} onClose={() => setNewChat(null)} />}
      {planning && mayPlanMeetings && (
        <MeetingWizard
          ctx={meetingCtx}
          calendar={planning.calendar ?? null}
          initialStart={planning.start}
          initialAllDay={planning.allDay}
          onClose={() => setPlanning(null)}
          onSaved={(id, kind) => {
            setPlanning(null);
            // A poll has no time to show there yet.
            if (planning.onPlanned && kind === "time") return planning.onPlanned();
            location.hash = meetingHash(id);
          }}
        />
      )}
      {connectingCalendar && !boot.user.demo && (
        <CalendarWizard
          workspaceId={boot.workspace.id}
          journals={calendarTargets.journals}
          databases={calendarTargets.databases}
          spaces={calendarTargets.spaces}
          demo={!!boot.user.demo}
          initial={connectingCalendar}
          onClose={() => setConnectingCalendar(null)}
        />
      )}
      {/* The docked side panel's place (modules/settings-kit/ui/side-panel.tsx). */}
      <div id={SIDE_DOCK_ROOT} className="side-dock-root" />
      {!signedOut && <CallHost self={{ id: boot.user.id, name: boot.user.name, admin: !!boot.user.isAdmin }} onAccept={() => frames.setPresenting(null)} />}
      <AppPromo paused={onboarding} firstSession={firstSession} />
      {/* Offline use on a device the introduction did not run on (#295):
          for people who went through the introduction (it asks there), once
          per device, not while it is open and not over the settings (they
          have the same switch under "Offline & Geräte"). */}
      {!onboarding && boot.gettingStarted && !desktopOfflineAsk && screen !== "settings" && (
        <OfflineOfferPrompt userId={boot.user.id} workspaceId={boot.workspace.id} guest={!!boot.workspace.guest} demo={!!boot.user.demo} />
      )}
      {desktopOfflineAsk && (
        <OfflineOfferPrompt
          key={desktopOfflineAsk.id}
          userId={boot.user.id}
          workspaceId={boot.workspace.id}
          guest={!!boot.workspace.guest}
          demo={!!boot.user.demo}
          request
          onEnabled={async () => {
            await offlineKeep.toggle(desktopOfflineAsk, true);
          }}
          onClosed={() => setDesktopOfflineAsk(null)}
        />
      )}
      {/* #marketplace-import and "Vorlage aus Datei importieren" (modules/editor-kit/ui/marketplace.tsx). */}
      <MarketplaceReceiver
        config={boot.instance?.marketplace}
        boot={boot}
        onSwitchWorkspace={(id) => switchWorkspace(id)}
        FlowletImport={FlowletImport}
        onImported={async (result) => {
          await refresh().catch(refreshFailed);
          if (result.pageId) runWorkspaceAction(openPage(result.pageId));
        }}
      />
      {onboarding && (
        <Onboarding
          boot={boot}
          theme={theme}
          chooseTheme={chooseTheme}
          mutate={(b) => mutate({ workspaceId: boot.workspace.id, ...b })}
          refresh={refresh}
          initialStep={onboardingStep}
          firstRun={firstIntro}
          onOpenPage={(pageId) => runWorkspaceAction(openPage(pageId))}
          onOpenHash={(hash) => {
            location.hash = hash;
          }}
          onClose={() => {
            setOnboarding(false);
            setOnboardingStep(undefined);
            setFirstIntro(false);
          }}
        />
      )}
      {setupCode !== null && (
        <SetupLinkDialog
          code={setupCode}
          isAdmin={!!boot.user.isAdmin}
          demo={!!boot.user.demo}
          ai={boot.ai}
          mutate={(b) => mutate({ workspaceId: boot.workspace.id, ...b })}
          workspaceId={boot.workspace.id}
          onClose={() => setSetupCode(null)}
        />
      )}
      {/* "Drucken / PDF" with options and presets (#215). */}
      <PrintDialogHost
        settings={boot.print}
        workspace={boot.printPresets}
        workspaceId={boot.workspace.id}
        owner={boot.workspace.role === "owner" && !boot.workspace.guest}
        command={runCommand}
      />
      {/* "Neu in Flowplan" (#223): once after an update, and on request. */}
      <WhatsNew
        notes={boot.updateNotes}
        paused={onboarding}
        onSeen={() => api("/api/command", { action: "profile.updateNotes", seen: true })}
      />
      <FindInPage open={find.open} focusKey={find.key} onClose={() => setFind((f) => ({ ...f, open: false }))} />
      {shortcutsMounted && <KeyboardShortcuts
        open={shortcuts}
        onClose={() => setShortcuts(false)}
        ai={!!uiAi?.features.write.ok}
        overrides={boot.shortcuts || {}}
        singleKeys={boot.singleKeys !== false}
        onSave={async (change) => {
          const result = await api<{ bindings: KeymapOverrides; singleKeys: boolean }>("/api/command", { action: "shortcuts.save", ...change });
          setBoot((b) => ({ ...b, shortcuts: result.bindings, singleKeys: result.singleKeys }));
          setKeymapOverrides(result.bindings);
          setSingleKeys(result.singleKeys);
        }}
      />}
      {spacePublish && <SpacePublishDialog spaceId={spacePublish} onClose={() => setSpacePublish(null)} onError={notifyError} />}
      {spaceExport && (
        <SpaceExportDialog spaces={boot.spaces} initial={spaceExport} onClose={() => setSpaceExport(null)} />
      )}
      {contentManager && (
        <ContentManager
          {...contentManager}
          workspaceId={boot.workspace.id}
          spaces={boot.spaces}
          members={boot.members}
          userId={boot.user.id}
          act={act}
          onOpen={(id) => {
            setContentManager(null);
            runWorkspaceAction(openPage(id));
          }}
          onClose={() => setContentManager(null)}
        />
      )}
      {newSubspace && (
        <SubspaceCreate
          parent={newSubspace}
          onClose={() => setNewSubspace(null)}
          onCreate={async (input) => {
            const r = z.object({ id: z.string() }).safeParse(await act({ action: "space.create", workspaceId: boot.workspace.id, name: input.name, private: input.private, parentId: newSubspace.id })).data;
            if (!r) return false;
            folds.change({ [`so:${r.id}`]: true });
            location.hash = subspaceHash(r.id);
            return true;
          }}
        />
      )}
      {spaceManager && (
        <SpaceManager
          space={spaceManager.space}
          purge={spaceManager.purge}
          remove={spaceManager.remove}
          protection={spaceManager.protection}
          counts={boot.pageCounts?.spaces[spaceManager.space.id] || (boot.pageCounts ? { pages: 0, days: 0 } : undefined)}
          manageAccess={boot.workspace.role === "owner"}
          parentName={spaceManager.space.parent_id ? boot.spaces.find((sp) => sp.id === spaceManager.space.parent_id)?.name : undefined}
          pages={activePages.filter((p) => p.space_id === spaceManager.space.id && !p.parent_id && !p.parent_row_id).map((p) => ({ id: p.id, title: p.title }))}
          mayMove={manageableSpaces.has(spaceManager.space.id) && boot.spaces.some((sp) => sp.id === spaceManager.space.id)}
          onMoved={(to, back, restorePrivateAt) => spaceMoved(spaceManager.space, to, back, restorePrivateAt)}
          onClose={() => setSpaceManager(null)}
          onDone={refresh}
        />
      )}
      <BulkMoveDialog
        bulkDialog={bulkDialog}
        setBulkDialog={setBulkDialog}
        t={t}
        bulkSearch={bulkSearch}
        submitBulkMove={submitBulkMove}
        bulkTarget={bulkTarget}
        bulkTargets={bulkTargets}
        setBulkTarget={setBulkTarget}
        activePages={activePages}
        boot={boot}
        bulkIntoDatabase={bulkIntoDatabase}
        bulkAsRecords={bulkAsRecords}
        setBulkAsRecords={setBulkAsRecords}
        selectedPages={selectedPages}
        bulkBusy={bulkBusy}
      />
      {paletteMounted && <CommandPalette
        handle={attachPalette}
        workspaceId={boot.workspace.id}
        chatSearch={chatShown}
        onOpenChat={(hash, mode) => {
          if (mode !== "here" && tabs.on && tabs.openPlace(hash, mode)) return;
          location.hash = hash;
        }}
        pages={activePages}
        spaces={boot.spaces}
        members={boot.members}
        userId={boot.user.id}
        recordParents={boot.recordParents ?? NO_RECORD_PARENTS}
        taxonomy={boot.taxonomy}
        recentVisits={boot.recentVisits}
        hasJournal={workspaceHasJournal}
        phone={phone}
        tabsEnabled={tabs.on}
        canAsk={canAsk}
        clock={clock}
        commands={paletteCommands}
        onCommand={runPaletteCommand}
        onOpen={openPaletteHit}
        onAsk={openAsk}
        newPage={namedPageSpace ? { place: namedPageSpace.name, create: (title) => runWorkspaceAction(createNamedPage(title)) } : null}
        onSaveCollection={(query, name) => {
          newCollection(query);
          setCollectionDraft((d) => d && { ...d, name });
        }}
        onOpened={onPaletteOpened}
      />}
      {/* Mounted with the first opening and kept: a closed panel keeps its
          conversation (and a running answer) for the next time. */}
      {canAsk && (askMounted || !!ask) && (
        <AskPanel
          open={!!ask}
          hidden={focusMode && screen === "page"}
          request={ask}
          onClose={() => setAsk(null)}
          width={askWidth}
          onWidth={setAskWidth}
          pinned={askPinned}
          onPinned={setAskPinned}
          workspaceId={boot.workspace.id}
          ai={uiAi}
          spaces={boot.spaces}
          userName={boot.user.name}
          pages={boot.pages}
          recentVisits={boot.recentVisits}
          currentPage={
            screen === "page" && data
              ? {
                  id: data.page.id,
                  title: data.page.title || t("Ohne Titel", "Untitled"),
                  kind: data.page.kind,
                  // Suggested changes need edit rights (checked again on the server).
                  editable: mayEdit && data.page.kind === "document",
                  encrypted: !!data.encrypted,
                  // "Was ist diese Woche fällig?" needs a date to look at.
                  hasDate: data.page.kind === "database" && !!data.database?.fields.some((f) => f.type === "date"),
                }
              : null
          }
          onOpenSource={(pid, rowId) => {
            // The panel stays open beside the page (#59).
            runWorkspaceAction(openPage(pid, rowId ? { pageId: pid, rowId } : undefined));
          }}
        />
      )}
    </>
  );
}
