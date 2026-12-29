// A record's title outside the app's views (modules/database-model/record-title.ts): people by
// name, dates and numbers in their format – never what the cell stores.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-record-title-"));
const { one, run, id, all } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap, database } = await import("../modules/api/api");
const { buildNotice, dueItems } = await import("../modules/notifications/notification-events");
const { processPageReminders } = await import("../modules/notifications/page-reminders");
const { enterContentLocale } = await import("../modules/platform/content-locale");
// German texts expected: content outside of a request in German, not in the default language.
enterContentLocale("de");

const uid = id();
await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Anna", "anna@example.test");
const anna: Identity = { id: uid, name: "Anna", email: "anna@example.test", groups: [], isAdmin: false, disabled: 0, created_at: "" };
const wid = await createWorkspace(uid, "Agentur");
const spaceId = (await bootstrap(anna, wid)).spaces[0].id;
const act = async <Input extends { action: string }>(input: Input) => await command(anna, input);
const reminderAnswer = z.object({ reminder: z.object({ title: z.string() }) });

for (const [type, value, shown, more] of [
  ["person", uid, "Anna", {}],
  ["date", "2026-12-01", "2026-12-01", {}],
  ["number", 1234.5, "1.234,50\u00a0€", { format: "eur" }],
  ["text", "Angebot", "Angebot", {}],
] as const)
  test(`a ${type} as the title: notices, due items and reminders`, async () => {
    const db = createdResult(await act({ action: "page.create", workspaceId: wid, spaceId, title: `DB ${type}`, kind: "database" })).id;
    const d = await database(db);
    await act({ action: "database.update", pageId: db, version: d.version, fields: [{ id: "title", name: "Wer", type, ...more }, { id: "due", name: "Fällig", type: "date" }], views: [{ ...d.views[0], filters: [], sorts: [] }] });
    const row = createdResult(await act({ action: "row.create", pageId: db, cells: { title: value, due: "2026-12-02" } })).id;
    assert.equal((await buildNotice("row.created", { pageId: db, rowId: row }, "Anna", anna, "de")).title, shown);
    assert.deepEqual((await dueItems(wid, db, "2026-12-28", 10, anna)).map((item) => item.title), [shown]);
    assert.equal(reminderAnswer.parse(await act({ action: "pageReminder.set", pageId: db, rowId: row, at: Date.now() + 60_000 })).reminder.title, shown);
    await processPageReminders(Date.now() + 200_000);
    const [{ body }] = await all<{ body: string }>("SELECT body FROM notifications WHERE row_id=?", row);
    assert.ok(body.includes(shown) && (shown === value || !body.includes(String(value))), body);
    assert.ok(await one("SELECT 1 FROM rows WHERE id=?", row));
  });
