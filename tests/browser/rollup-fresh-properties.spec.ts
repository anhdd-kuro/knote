import { test, expect } from "@playwright/test";
import { chooseNewPropertyType } from "./database-controls";
import { createdResult } from "../helpers/created-result";
import type { Field } from "../../modules/shared/types";

// The property dialog of a rollup offers the linked database's properties as
// they are now, like the relation's dialog: one added there while it is open
// shows without closing the dialog, let alone the page.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

test("a rollup's choice follows the linked database", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "Once is enough.");
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "profile.onboarded" });
  const create = async (title: string) =>
    createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title, kind: "database" })).id;
  const fields = async (pageId: string, more: Field[]) => {
    const { database } = await (await page.request.get(`/api/pages/${pageId}`)).json();
    await command({
      action: "database.update",
      pageId,
      version: database.version,
      fields: [{ id: "title", name: "Name", type: "text" }, ...more],
      views: [{ id: "table", name: "Tabelle", type: "table", filters: [], sorts: [] }],
    });
  };
  const target = await create("Aufwand");
  const source = await create("Projekte mit Aufwand");
  await fields(target, [{ id: "hours", name: "Stunden", type: "number" }]);
  await fields(source, [{ id: "work", name: "Aufwand", type: "relation", relationPage: target }]);

  await page.goto(`/#page=${source}`);
  await chooseNewPropertyType(page, "Rollup");
  const dialog = page.getByRole("dialog", { name: "Eigenschaft hinzufügen", exact: true });
  await dialog.getByLabel("Eigenschaftstyp", { exact: true }).selectOption("rollup");
  await dialog.getByLabel("Rollup-Relation", { exact: true }).selectOption("work");
  const options = dialog.getByLabel("Rollup-Eigenschaft", { exact: true }).locator("option");
  await expect(options.filter({ hasText: "Stunden" })).toHaveCount(1);
  await fields(target, [
    { id: "hours", name: "Stunden", type: "number" },
    { id: "cost", name: "Kosten", type: "number" },
  ]);
  await expect(options.filter({ hasText: "Kosten" })).toHaveCount(1, { timeout: 20_000 });
});
