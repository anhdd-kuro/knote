import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import type { Identity } from "../modules/shared/types";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-tasks-own-settings-"));
const { run, all, id } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command } = await import("../modules/api/api");
const { tick } = await import("../modules/workspaces/workspace-live");
const { watchWorkspace } = await import("../modules/app-shell/watch-workspace");

async function account(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}
const made = z.object({ id: z.string() });

test("a saved view and the shown properties of My tasks reach the person's other devices, and nobody else's", async () => {
  const anna = await account("anna"),
    ben = await account("ben");
  const workspaceId = await createWorkspace(anna.id, "Tasks");
  await run("INSERT INTO members(workspace_id,user_id,role) VALUES(?,?,?)", workspaceId, ben.id, "editor");
  const [space] = z.array(made).parse(await all("SELECT id FROM spaces WHERE workspace_id=? LIMIT 1", workspaceId));
  const database = made.parse(await command(anna, { action: "page.create", workspaceId, spaceId: space.id, kind: "database", title: "Parts" })).id;
  const tab = (person: Identity) => {
    const parts: string[] = [];
    const stop = watchWorkspace(person, workspaceId, (event) => {
      parts.push(...(z.object({ parts: z.array(z.string()).optional() }).parse(JSON.parse(event.replace(/^data: /, "").trim())).parts ?? []));
    });
    return { parts, stop };
  };
  const mine = tab(anna),
    other = tab(ben);
  const rounds = async () => {
    for (let i = 0; i < 20 && !mine.parts.includes("profile"); i++) await tick();
  };
  const told = async <Body extends { action: string }>(body: Body) => {
    for (let i = 0; i < 3; i++) await tick();
    mine.parts.length = other.parts.length = 0;
    const result = await command(anna, body);
    await rounds();
    assert.ok(mine.parts.includes("profile"), body.action);
    assert.equal(other.parts.includes("profile"), false, body.action);
    return result;
  };
  try {
    const view = made.parse(await told({ action: "recordView.save", workspaceId, name: "Mine", filter: { databases: [], query: "", mine: true, open: true, due: "any" } }));
    await told({ action: "recordView.delete", viewId: view.id });
    await told({ action: "tasks.properties", databaseId: database, fields: [] });
  } finally {
    mine.stop();
    other.stop();
  }
});
