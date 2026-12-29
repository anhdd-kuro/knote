// A backup restored on the setup screen replaces the database file while the
// server runs (modules/platform/db.ts reopenDatabase). A worker thread keeps a connection
// of its own: one from before read the replaced file on, and database pages
// were "not found" until the thread ended.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Identity } from "../modules/shared/types";
import { createdResult } from "./helpers/created-result";

const folder = () => mkdtempSync(join(tmpdir(), "flowplan-reopened-workers-"));
process.env.FLOWPLAN_DATA_DIR = folder();
process.env.FLOWPLAN_WORKERS = "1";
const { run, id, reopenDatabase } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { bootstrap, command } = await import("../modules/api/api");
const { openDatabase } = await import("../modules/databases/page-open");
const pool = await import("../modules/platform/worker-pool");

async function databasePage() {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, "Ana", `${uid}@example.test`);
  const ana: Identity = { id: uid, name: "Ana", email: `${uid}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
  const wid = await createWorkspace(uid, "Werkstatt");
  const page = createdResult(await command(ana, { action: "page.create", workspaceId: wid, spaceId: (await bootstrap(ana, wid)).spaces[0].id, title: "Projekte", kind: "database" }));
  return () => openDatabase(ana, page.id, false);
}
// Opens the page until a worker thread did it.
async function openedByWorker(t: TestContext, open: Awaited<ReturnType<typeof databasePage>>) {
  const before = pool.workerPoolState().completed;
  let asked = 0,
    found = 0;
  // A thread loads the whole server's code first: seconds on a loaded machine.
  await t.waitFor(
    async () => {
      // A busy server: a thread is started for the next time.
      pool.markLoopBusy(true);
      asked++;
      if (await open()) found++;
      assert.ok(pool.workerPoolState().completed > before, "a worker thread opened it");
    },
    { interval: 20, timeout: 60_000 },
  );
  assert.equal(found, asked, "the database page is found, every time");
}

test("after the database is replaced, worker threads read the new one", { skip: !!process.env.DATABASE_URL }, async (t) => {
  t.after(() => pool.stopWorkers());
  await openedByWorker(t, await databasePage());
  process.env.FLOWPLAN_DATA_DIR = folder();
  await reopenDatabase();
  await openedByWorker(t, await databasePage());
});
