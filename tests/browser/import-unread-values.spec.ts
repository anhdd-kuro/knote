import { test, expect, type Page } from "@playwright/test";
import { z } from "zod";
import { createdResult } from "../helpers/created-result";
import type { JsonMembers } from "../../modules/shared/json-value";

// A CSV with values a number or date property cannot hold: Flowplan names
// them (row, property, value) before anything is written, and imports
// without them or not at all.

async function signIn(page: Page) {
  const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const command = async (data: JsonMembers) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  return { boot, command };
}
const importedPage = z.object({
  database: z.object({
    version: z.number(),
    views: z.array(z.json()),
    fields: z.array(z.object({ id: z.string(), name: z.string(), type: z.string() }).catchall(z.json())),
  }),
  rows: z.array(z.object({ cells: z.record(z.string(), z.json()) })),
});
const pageData = async (page: Page, id: string) => importedPage.parse(await (await page.request.get(`/api/pages/${id}`)).json());

test("import: unreadable values are named first; cancel writes nothing, the import goes without them", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { boot, command } = await signIn(page);
  await command({ action: "profile.onboarded" });
  const id = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Ausgaben ${info.project.name} ${Date.now()}`, kind: "database", databaseKind: "empty" })).id;
  const d = (await pageData(page, id)).database;
  const title = d.fields[0].id;
  await command({
    action: "database.update",
    pageId: id,
    version: d.version,
    views: d.views,
    fields: [{ ...d.fields[0], name: "Posten" }, { id: "amount", name: "Betrag", type: "number" }, { id: "paid", name: "Bezahlt am", type: "date" }],
  });
  await page.goto(`/#page=${id}`);
  await expect(page.getByRole("button", { name: info.project.name === "mobile" ? "Importieren" : "Weitere Werkzeuge", exact: true })).toBeVisible({ timeout: 20_000 });
  const choose = async () =>
    await page.locator('input[type=file][accept*=".xlsx"]').setInputFiles({
      name: "Ausgaben.csv",
      mimeType: "text/csv",
      buffer: Buffer.from("Posten,Betrag,Bezahlt am\nMiete,950,2026-11-02\nStrom,auf Anfrage,2026-11-05\nWasser,38,2026-02-30\n"),
    });

  // Every column has its property: only the values are asked about.
  await choose();
  const question = page.getByRole("dialog", { name: "Nicht lesbare Werte" });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await expect(question.getByText("2 Werte passen nicht zu ihrer Eigenschaft. Es wurde noch nichts importiert.")).toBeVisible();
  await expect(question.getByRole("listitem")).toHaveText(["Zeile 3 · Betragauf Anfrage", "Zeile 4 · Bezahlt am2026-02-30"]);
  await question.screenshot({ path: `test-results/import-unread-values-${info.project.name}.png` });
  await question.getByRole("button", { name: "Abbrechen" }).click();
  await expect(question).toBeHidden();
  expect((await pageData(page, id)).rows).toHaveLength(0);

  await choose();
  await question.getByRole("button", { name: "Ohne diese Werte importieren" }).click({ timeout: 20_000 });
  await expect(question).toBeHidden({ timeout: 20_000 });
  await expect
    .poll(async () => (await pageData(page, id)).rows.map((r) => [r.cells[title], r.cells.amount, r.cells.paid]).sort(), { timeout: 20_000 })
    .toEqual([
      ["Miete", 950, "2026-11-02"],
      ["Strom", null, "2026-11-05"],
      ["Wasser", 38, ""],
    ]);
  await expect(page.getByText("Wasser").first()).toBeVisible({ timeout: 20_000 });

  // The database has records now: the columns are asked first, then the values.
  await choose();
  const mapping = page.getByRole("dialog", { name: "Spalten zuordnen" });
  await mapping.getByRole("button", { name: "Importieren" }).click({ timeout: 20_000 });
  await expect(question).toBeVisible({ timeout: 20_000 });
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  expect((await pageData(page, id)).rows).toHaveLength(3);
  expect(errors).toEqual([]);
});
