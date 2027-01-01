import { createdResult } from "../helpers/created-result";
import { z } from "zod";
import { test, expect, type Page } from "@playwright/test";
import { recordMenuItem } from "./phone-record";

// #2008: a property added and changed from the open record, with the
// database's own dialog. And the text of a record on a page of its own
// starts under its heading: the block handles reach into the page's margin.
const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

async function setup(page: Page) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const db = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Orte ${Date.now()}`, kind: "database" }));
  const row = createdResult(await command({ action: "row.create", pageId: db.id, cells: { title: "Crestvale" } }));
  const fields = async () => z.array(z.object({ name: z.string() })).parse((await (await page.request.get(`/api/pages/${db.id}`)).json()).database.fields).map((f) => f.name);
  return { db: db.id, row: row.id, fields };
}

test("a property is added and renamed from the open record", async ({ page }) => {
  const f = await setup(page);
  await page.goto(`/#page=${f.db}&row=${f.row}`);
  const entry = page.getByRole("dialog", { name: /^Eintrag „/ });
  await expect(entry.locator(".row-properties")).toBeVisible({ timeout: 30_000 });
  // Nothing extra until the layout settings are open.
  await expect(entry.getByRole("button", { name: "Eigenschaft", exact: true })).toHaveCount(0);
  await recordMenuItem(page, entry, "Layout anpassen");
  await entry.getByRole("button", { name: "Eigenschaft", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Eigenschaft hinzufügen" });
  await add.getByRole("textbox", { name: "Eigenschaftsname" }).fill("Klima");
  await add.locator(".button.primary").click();
  await expect(add).toBeHidden();
  // Still empty, and still shown in the record it was made from.
  await expect(entry.locator(".row-property-label", { hasText: "Klima" })).toBeVisible();
  await expect.poll(f.fields).toContain("Klima");

  await entry.getByRole("button", { name: "„Klima“ verschieben" }).click();
  await page.getByRole("dialog", { name: "Eigenschaft verschieben" }).getByRole("button", { name: "Eigenschaft bearbeiten …" }).click();
  const edit = page.getByRole("dialog", { name: "Eigenschaft bearbeiten" });
  await edit.getByRole("textbox", { name: "Eigenschaftsname" }).fill("Klimazone");
  await edit.locator(".button.primary").click();
  await expect(edit).toBeHidden();
  await expect(entry.locator(".row-property-label", { hasText: "Klimazone" })).toBeVisible();
  await expect.poll(f.fields).toContain("Klimazone");
});

test("a record's page: the text starts under its heading, the handles in the margin", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "A record's own page and the + button are the computer's.");
  const f = await setup(page);
  await page.goto(`/#page=${f.db}&row=${f.row}&full=1`);
  const record = page.locator(".record-page");
  const text = record.locator(".ProseMirror p").first();
  await expect(text).toBeVisible({ timeout: 30_000 });
  await expect(record.locator(".block-editor-surface.with-block-handles")).toBeVisible();
  const heading = (await record.locator(".row-document-heading").boundingBox())!;
  const line = (await text.boundingBox())!;
  expect(Math.abs(line.x - heading.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(line.x + line.width - (heading.x + heading.width))).toBeLessThanOrEqual(1);
  // The handles are whole and inside the page.
  await text.hover();
  const handle = record.locator(".document-block-handle").first();
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const area = (await page.locator(".record-full-page").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(area.x);
  expect(box.x + box.width).toBeLessThanOrEqual(line.x);
});
