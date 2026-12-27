import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import * as Y from "yjs";
import type { Identity, Page } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-bootstrap-signals-"));
const { id, run, one, transaction } = await import("../modules/platform/db");
const { bootstrap, command } = await import("../modules/api/api");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { state, tick } = await import("../modules/workspaces/workspace-live");
const { watchWorkspace } = await import("../modules/app-shell/watch-workspace");
const { uploadBranding } = await import("../modules/publishing/branding");
const { noteGettingStarted } = await import("../modules/onboarding/getting-started");
const { htmlState } = await import("../modules/document-model/document-server");
const { syncDocTasks } = await import("../modules/tasks/doc-tasks");
const { importSettingsFile } = await import("../modules/admin-console/settings-file");
const { visitPage } = await import("../modules/document-model/page-activity");
const { CLEAR_THEME, DEFAULT_THEME_ID } = await import("../modules/appearance/ui-theme");

async function user(name: string, isAdmin = false): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email,onboarded_at) VALUES(?,?,?,?,1)", uid, uid, name, `${name}@example.com`);
  return { id: uid, name, email: `${name}@example.com`, groups: [], isAdmin, disabled: 0, created_at: "" };
}
const owner = await user("owner"),
  member = await user("member"),
  wid = await createWorkspace(owner.id, "Eins"),
  other = await createWorkspace(owner.id, "Zwei");
for (const workspaceId of [wid, other]) await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", workspaceId, member.id, "editor");
const team = (await bootstrap(owner, wid)).spaces[0].id;
const act = async <Input extends { action: string }>(body: Input) => await command(owner, { workspaceId: wid, ...body });
const make = async <Input extends { action: string }>(body: Input) => createdResult(await act(body)).id;
const page = await make({ action: "page.create", spaceId: team, title: "Seite" });
const base = await make({ action: "page.create", spaceId: team, title: "Liste", kind: "database" });
const journal = await make({ action: "page.create", spaceId: team, title: "Tagebuch", kind: "journal" });
await run("INSERT INTO pages(id,workspace_id,space_id,parent_id,title,journal_date) VALUES(?,?,?,?,?,?)", id(), wid, team, journal, "Tag", "2030-01-01");
const row = await make({ action: "row.create", pageId: base, cells: { title: "Eintrag" } });

const EVERYBODY = "everybody",
  PERSON = "the person",
  OWN_SETTING = "the person, changesOwnSettings()",
  VERSION = "everybody, a version of cache-versions.ts",
  NOTIFICATION = "the person, a notification",
  MINUTE = "nobody: 60 s are fine";
const SIGNALS = {
  user: VERSION, members: VERSION, pages: VERSION, spaces: VERSION, trashedSpaces: VERSION, managedSpaces: VERSION, writableSpaces: VERSION,
  accessVersion: VERSION, reviewsDue: VERSION, recordParents: VERSION, sampleSpace: VERSION,
  workspaces: EVERYBODY, workspace: EVERYBODY, look: EVERYBODY, uiTheme: EVERYBODY, branding: EVERYBODY, linkRules: EVERYBODY, printPresets: EVERYBODY,
  discoveryPanels: EVERYBODY, modules: EVERYBODY, navigation: EVERYBODY, taxonomy: EVERYBODY, collections: EVERYBODY, home: EVERYBODY, pageCounts: EVERYBODY,
  journalSidebar: EVERYBODY, journalDayTitle: EVERYBODY, journalDayTitleCustom: EVERYBODY,
  captureInbox: PERSON, favorites: PERSON, todayFavorites: PERSON, favoriteRows: PERSON, gettingStarted: PERSON, newTasks: PERSON, dueTasks: PERSON, overdueTasks: PERSON,
  ai: PERSON,
  notifications: NOTIFICATION, notificationsMore: NOTIFICATION, notificationsUnread: NOTIFICATION,
  ...Object.fromEntries(
    [
      "lookChoice", "plainLook", "personalLook", "uiFont", "textSize", "hiddenSidebarTools", "textMenu", "print", "pageIcon", "externalLinkIcon", "discoveryFolds", "quoteShortcut",
      "googleEmbedsAuto", "nextcloudEmbedsAuto", "formattingToolbar", "toolbarLayout", "toolbarLayoutDefault", "toolbarLayoutCustom", "motion", "corners", "installHint", "fullWidthPages",
      "commentMargin", "subpageList", "pageComments", "strikeDoneTasks", "whiteboardCanvas", "pageOpen", "sidebarTabs", "sidebarTabLayout", "sidebarLayout", "pageMode", "notificationSound",
      "taskDoneSound", "clock", "postponeOptions", "startScreen", "settingsLevel", "language", "onboarding", "notificationPrefs", "weeklyDigest", "shortcuts",
    ].map((field) => [field, OWN_SETTING]),
  ),
  localAccount: MINUTE, hasPassword: MINUTE, ssoLinked: MINUTE, ldapAccount: MINUTE, pendingDeletion: MINUTE, deviceHours24: MINUTE, updateNotes: MINUTE, trashDays: EVERYBODY,
  recentVisits: MINUTE, taskDay: MINUTE, incidentThreshold: MINUTE, sidebar: MINUTE, myTasksFolded: MINUTE, instance: MINUTE, myLimits: MINUTE,
} satisfies Record<string, string>;

test("every field of the bootstrap has a signal, or 60 seconds are fine for it", async () => {
  const fields = Object.keys(await bootstrap({ ...owner, isAdmin: true }, wid));
  assert.deepEqual(fields.filter((field) => !(field in SIGNALS)), [], "assign a signal in SIGNALS and send it where the field's tables are written");
  assert.deepEqual(Object.keys(SIGNALS).filter((field) => !fields.includes(field)), []);
});

function tab(person: Identity, workspaceId = wid) {
  const got: { type: string; parts?: string[] }[] = [];
  const stop = watchWorkspace(person, workspaceId, (event) => got.push(JSON.parse(event.replace(/^data: /, "").trim())));
  return { stop, got, loads: () => [...new Set(got.splice(0).flatMap((s) => s.parts ?? []))].filter((part) => part !== "pages").sort() };
}
async function settled(...tabs: ReturnType<typeof tab>[]) {
  for (let quiet = 0, before = -1, i = 0; quiet < 3 && i < 200; i++) {
    while (!(await tick())) await setImmediate();
    const count = tabs.reduce((n, t) => n + t.got.length, 0);
    quiet = count === before ? quiet + 1 : 0;
    before = count;
  }
}

type Boot = Awaited<ReturnType<typeof bootstrap>>;
type Step = [label: string, field: keyof Boot | null, work: () => Promise<Awaited<ReturnType<typeof command>> | void>];
const covered = new Set<string>();
async function told(whom: typeof EVERYBODY | typeof PERSON, steps: Step[], workspaceId = wid) {
  const mine = tab(owner, workspaceId),
    others = tab(member, workspaceId);
  const listener = whom === EVERYBODY ? member : owner;
  const shown = async (field: keyof Boot | null) => field && JSON.stringify((await bootstrap(listener, workspaceId))[field]);
  const silent: string[] = [];
  for (const [label, field, work] of steps) {
    const before = await shown(field);
    await settled(mine, others);
    mine.loads();
    others.loads();
    await work();
    await settled(mine, others);
    const heard = { mine: mine.loads(), others: others.loads() };
    if (field) {
      covered.add(field);
      assert.notEqual(await shown(field), before, `${label} changes ${field}`);
    }
    if (whom === EVERYBODY ? !heard.others.length : !heard.mine.length) silent.push(label);
    if (whom === PERSON) assert.deepEqual(heard.others, [], `${label}: nobody else`);
  }
  mine.stop();
  others.stop();
  assert.deepEqual(silent, [], "changed the workspace data without a signal");
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>';
test("what everybody in the workspace sees asks every tab for the bootstrap", async () => {
  const tag = await make({ action: "tag.save", name: "Alpha" }),
    second = await make({ action: "tag.save", name: "Beta" }),
    third = await make({ action: "tag.save", name: "Gamma" });
  let property = "",
    theme = "",
    collection = "";
  const layout = (await bootstrap(owner, wid)).home.layout;
  await told(EVERYBODY, [
    ["a tag's colour", "taxonomy", () => act({ action: "tag.save", tagId: tag, name: "Alpha", color: "red" })],
    ["a tag's name", "taxonomy", () => act({ action: "tag.save", tagId: tag, name: "Aleph" })],
    ["the order of the tags", "taxonomy", () => act({ action: "tag.reorder", order: [third, second, tag] })],
    ["a tag's scope", "taxonomy", () => act({ action: "tag.scope", tagId: third, spaceId: team })],
    ["two tags become one", "taxonomy", () => act({ action: "tag.merge", tagId: second, into: tag })],
    ["a tag deleted", "taxonomy", () => act({ action: "tag.delete", tagId: tag })],
    ["a property", "taxonomy", async () => { property = await make({ action: "property.save", name: "Stand", type: "select", options: ["offen"] }); }],
    ["a property's name", "taxonomy", () => act({ action: "property.save", propertyId: property, name: "Status" })],
    ["the order of the properties", "taxonomy", async () => act({ action: "property.reorder", order: [property, await make({ action: "property.save", name: "Ort", type: "text" })] })],
    ["a property's scope", "taxonomy", () => act({ action: "property.scope", propertyId: property, spaceId: team })],
    ["a property deleted", "taxonomy", () => act({ action: "property.delete", propertyId: property })],
    ["the workspace's name", "workspace", () => act({ action: "workspace.update", name: "Eins und" })],
    ["the workspace's icon", "workspace", () => act({ action: "workspace.update", icon: "🌱" })],
    ["hidden places", "navigation", () => act({ action: "workspace.update", hidden: ["tasks"] })],
    ["the look", "look", () => act({ action: "workspace.theme", theme: { logoColor: "#be123c" } })],
    ["a theme as the default", "uiTheme", async () => {
      theme = await make({ action: "theme.save", scope: "workspace", theme: { ...CLEAR_THEME, name: { de: "Eins", en: "One" } } });
      await act({ action: "workspace.uiTheme", themeId: theme });
    }],
    ["that theme changed", "uiTheme", () => act({ action: "theme.save", id: theme, theme: { ...CLEAR_THEME, name: { de: "Zwei", en: "Two" } } })],
    ["that theme deleted", "uiTheme", () => act({ action: "theme.delete", id: theme })],
    ["the default theme", "uiTheme", () => act({ action: "workspace.uiTheme", themeId: "clear" })],
    ["back to the first theme", "uiTheme", () => act({ action: "workspace.uiTheme", themeId: DEFAULT_THEME_ID })],
    ["the logo", "branding", () => uploadBranding(owner, { workspaceId: wid, slot: "logo", bytes: Buffer.from(SVG) })],
    ["the logo removed", "branding", () => act({ action: "workspace.branding.remove", slot: "logo" })],
    ["the link rules", "linkRules", () => act({ action: "workspace.linkRules", rules: [{ id: "t", name: "Ticket", pattern: "T-(\\d+)", template: "https://example.com/$1", enabled: true }] })],
    ["the print presets", "printPresets", () => act({ action: "workspace.printPresets", presets: [{ id: "a", name: "Extern", options: {} }], defaultId: "a" })],
    ["the panels below pages", "discoveryPanels", () => act({ action: "workspace.discoveryPanels", discoveryPanels: { related: false, backlinks: true, mentions: true } })],
    ["features switched off", "modules", () => act({ action: "workspace.modules", turnOff: ["flashcards"] })],
    ["the team's start page", "home", () => act({ action: "home.default", layout: { ...layout, widgets: [] } })],
    ["the team's start page removed", "home", () => act({ action: "home.default", layout: null })],
    ["a journal's days in the sidebar", "journalSidebar", () => act({ action: "journal.settings", pageId: journal, options: { sidebar: "all" } })],
    ["a journal's day titles", "journalDayTitle", () => act({ action: "journal.settings", pageId: journal, options: { dayTitleFormat: "custom", dayTitleCustom: "DD.MM." } })],
    ["the own form of the day titles", "journalDayTitleCustom", () => act({ action: "journal.settings", pageId: journal, options: { dayTitleFormat: "custom", dayTitleCustom: "D.M." } })],
    ["a journal's PIN", "pageCounts", () => act({ action: "journal.lock", pageId: journal, pin: "471108" })],
    ["a journal's PIN removed", "pageCounts", () => act({ action: "journal.lock", pageId: journal, pin: null, current: "471108" })],
    ["a shared collection", "collections", async () => { collection = await make({ action: "collection.create", name: "Alle", query: "alle", shared: true }); }],
    ["its name", "collections", () => act({ action: "collection.update", collectionId: collection, name: "Alles" })],
    ["no longer shared", "collections", () => act({ action: "collection.update", collectionId: collection, shared: false })],
    ["shared again", "collections", () => act({ action: "collection.update", collectionId: collection, shared: true })],
    ["deleted", "collections", () => act({ action: "collection.delete", collectionId: collection })],
    ["restored", "collections", () => act({ action: "collection.restore", collectionId: collection })],
    ["a page closed to the AI", null, () => act({ action: "ai.block", targetId: page, kind: "page", blocked: true })],
  ]);
});

test("the workspace menu of another workspace follows a new name", async () => {
  await told(EVERYBODY, [["the first workspace's name", "workspaces", () => act({ action: "workspace.update", name: "Umbenannt" })]], other);
});

test("what one person sees asks only that person's tabs for the bootstrap", async () => {
  await act({ action: "journal.lock", pageId: journal, pin: "471108" });
  let first = "",
    second = "";
  await told(PERSON, [
    ["a favourite", "favorites", () => act({ action: "favorite", pageId: page, value: true })],
    ["no favourite", "favorites", () => act({ action: "favorite", pageId: page, value: false })],
    ["a favourite record", "favoriteRows", () => act({ action: "favorite.row", pageId: base, rowId: row, value: true })],
    ["today as a favourite", "todayFavorites", () => act({ action: "favorite.today", pageId: journal, value: true })],
    ["the capture inbox", "captureInbox", () => act({ action: "capture.target", pageId: base })],
    ["no capture inbox", "captureInbox", () => act({ action: "capture.target", pageId: null })],
    ["the checklist", "gettingStarted", () => act({ action: "gettingStarted.start" })],
    ["a step of the checklist", "gettingStarted", () => act({ action: "gettingStarted.mark", item: "page", done: true })],
    ["a step noticed outside a command", "gettingStarted", async () => { await noteGettingStarted(owner.id, wid, "import"); }],
    ["a step noticed after a command", "gettingStarted", () => act({ action: "row.create", pageId: base, cells: { title: "Aufgabe" } })],
    ["the checklist hidden", "gettingStarted", () => act({ action: "gettingStarted.hide", hidden: true })],
    ["what the AI may read", "ai", () => act({ action: "ai.settings", scope: "selected" })],
    ["a rule for the AI", null, () => act({ action: "ai.rule", targetId: page, mode: "exclude" })],
    ["the own theme", "uiTheme", () => act({ action: "theme.choose", themeId: "clear" })],
    ["the journal locked again", "pageCounts", () => act({ action: "journal.relock", pageId: journal })],
    ["the journal unlocked", "pageCounts", () => act({ action: "journal.unlock", pageId: journal, pin: "471108" })],
    ["a collection", "collections", async () => { first = await make({ action: "collection.create", name: "Meine", query: "x" }); }],
    ["a copy", "collections", async () => { second = await make({ action: "collection.duplicate", collectionId: first }); }],
    ["the order of the collections", "collections", () => act({ action: "collection.reorder", order: [second, first] })],
    ["the start page", "home", async () => act({ action: "home.save", layout: { ...(await bootstrap(owner, wid)).home.layout, widgets: [] } })],
  ]);
});

test("the badge of new tasks follows a task given, renamed and seen, and typing in a new one asks once", async () => {
  const text = (await one<Page>("SELECT * FROM pages WHERE id=?", page))!;
  const write = (author: Identity, words: string) =>
    transaction(async () => {
      const ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, htmlState(`<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>${words} <span data-mention="${member.id}" class="mention">@member</span></p></li></ul>`));
      await syncDocTasks(author, text, null, ydoc);
      ydoc.destroy();
    });
  const mine = tab(member);
  const step = async (label: string, work: () => ReturnType<typeof command>, expected: { asked: boolean; fresh: number }) => {
    await settled(mine);
    mine.loads();
    await work();
    await settled(mine);
    assert.deepEqual({ asked: mine.loads().includes("profile"), fresh: (await bootstrap(member, wid)).newTasks }, expected, label);
  };
  const seen = async () => {
    await command(member, { action: "tasks.seen" });
    await run("UPDATE users SET tasks_seen_at=? WHERE id=?", Date.now() - 1, member.id);
    await run("UPDATE doc_tasks SET assigned_at=1 WHERE page_id=?", page);
  };
  await step("given", () => write(owner, "Rechnung"), { asked: true, fresh: 1 });
  await step("somebody else types in it", () => write(owner, "Rechnungen"), { asked: false, fresh: 1 });
  await step("renamed by the person", () => write(member, "Rechnung prüfen"), { asked: true, fresh: 0 });
  await step("renamed by somebody else", () => write(owner, "Rechnung zahlen"), { asked: true, fresh: 1 });
  await step("My tasks opened", seen, { asked: true, fresh: 0 });
  await step("renamed after it was seen", () => write(owner, "Rechnung ablegen"), { asked: true, fresh: 1 });
  covered.add("newTasks");
  mine.stop();
});

test("a change notification answered by opening its page asks for the bootstrap, a visit without one does not", async () => {
  const opened = (await one<Page>("SELECT * FROM pages WHERE id=?", page))!;
  await run("INSERT INTO notifications(id,user_id,body,page_id,kind) VALUES(?,?,?,?,'change')", id(), owner.id, "Geändert", page);
  await told(PERSON, [["the page opened", "notificationsUnread", async () => { await visitPage(owner, opened, null); }]]);
  const mine = tab(owner);
  await settled(mine);
  mine.loads();
  await visitPage(owner, opened, null);
  await settled(mine);
  assert.deepEqual(mine.loads(), []);
  mine.stop();
});

test("favourites of a selection signal after the commit, and not when it is rolled back", async () => {
  const mine = tab(owner);
  await settled(mine);
  mine.loads();
  const early: boolean[] = [];
  const mark = async () => {
    await command(owner, { action: "pages.bulk", workspaceId: wid, pageIds: [page, base], operation: "favorite" }, true);
    early.push(state.local.profiles.has(owner.id));
  };
  const undone = new Error("undone");
  await assert.rejects(transaction(async () => {
    await mark();
    throw undone;
  }), undone);
  await settled(mine);
  assert.deepEqual([early, mine.loads()], [[false], []], "rolled back");
  await transaction(mark);
  await settled(mine);
  assert.deepEqual([early, mine.loads()], [[false, false], ["profile"]], "committed");
  assert.deepEqual((await bootstrap(owner, wid)).favorites.toSorted(), [page, base].toSorted());
  mine.stop();
});

test("the days of the trash ask every tab, another setting of the instance does not", async () => {
  const admin = await user("admin", true);
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", wid, admin.id, "owner");
  const save = (settings: { trashDays: number; announcement?: string }) => command(admin, { action: "admin.settings", settings });
  const load = async (trashDays: number) => {
    const { ok } = await importSettingsFile(admin, { file: JSON.stringify({ format: "flowplan-settings", version: 1, instance: { trashDays } }), dryRun: false });
    assert.ok(ok);
  };
  await told(EVERYBODY, [
    ["the days of the trash from a settings file", "trashDays", () => load(9)],
    ["the days of the trash", "trashDays", () => save({ trashDays: 7 })],
  ]);
  const others = tab(member);
  await settled(others);
  others.loads();
  await save({ trashDays: 7, announcement: "Hallo" });
  await settled(others);
  assert.deepEqual(others.loads(), []);
  others.stop();
});

test("a tab learns that rights on single records may have gone, a new page does not look like that", async () => {
  const group = await make({ action: "group.create", name: "Lohn" });
  const target = await make({ action: "page.create", spaceId: team, title: "Ziel", kind: "database" });
  const inGroup = (enabled: boolean) => act({ action: "group.member", groupId: group, userId: member.id, enabled });
  await inGroup(true);
  await told(EVERYBODY, [
    ["a record for one group", "accessVersion", () => act({ action: "row.access", pageId: base, rowId: row, access: "private", grants: [{ groupId: group, role: "viewer" }] })],
    ["a person leaves the group", "accessVersion", () => inGroup(false)],
    ["the role in a space", "accessVersion", () => act({ action: "grant.set", resourceId: team, userId: member.id, role: "viewer" })],
    ["the group deleted", "accessVersion", () => act({ action: "group.delete", groupId: group })],
    ["a record in another database", "accessVersion", () => act({ action: "rows.transfer", pageId: base, targetPageId: target, rowIds: [row], mode: "move" })],
  ]);
  const { accessVersion } = await bootstrap(member, wid);
  await make({ action: "page.create", spaceId: team, title: "Neu" });
  await make({ action: "row.create", pageId: base, cells: { title: "Neu" } });
  assert.equal((await bootstrap(member, wid)).accessVersion, accessVersion);
});

test("each of these signals was seen for a real change of its field", () => {
  const elsewhere = ["dueTasks", "overdueTasks"];
  assert.deepEqual(Object.entries(SIGNALS).filter(([field, whom]) => (whom === EVERYBODY || whom === PERSON) && !covered.has(field) && !elsewhere.includes(field)).map(([field]) => field), []);
});
