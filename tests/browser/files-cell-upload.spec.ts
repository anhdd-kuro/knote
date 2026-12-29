import { z } from "zod";
import { test, expect } from "@playwright/test";
import { createdResult } from "../helpers/created-result";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";

for (const leave of ["stays", "clicks beside the table"])
  test(`a slow upload in a table cell is attached: somebody ${leave}`, async ({ page }, info) => {
    test.skip(info.project.name === "mobile", "Cell clicks with a pointer on wide screens.");
    await page.addLocatorHandler(page.getByRole("dialog", { name: "Willkommen bei K-Note" }), (intro) =>
      intro.getByRole("button", { name: "Überspringen" }).click(),
    );
    await page.request.post("/api/auth/demo", { headers: { origin } });
    const boot = await (await page.request.get("/api/bootstrap")).json();
    const command = async <Input extends { action: string }>(data: Input) => {
      const response = await page.request.post("/api/command", { headers: { origin }, data });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json();
    };
    const db = createdResult(await command({
      action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Langsame Datei ${Date.now()}`, kind: "database",
    }));
    const read = async () => (await page.request.get(`/api/pages/${db.id}`)).json();
    await command({
      action: "database.update",
      pageId: db.id,
      version: (await read()).database.version,
      fields: [{ id: "title", name: "Name", type: "text" }, { id: "files", name: "Anhänge", type: "files" }],
      views: [{ id: "table", name: "Tabelle", type: "table", filters: [], sorts: [] }],
    });
    await command({ action: "row.create", pageId: db.id, cells: { title: "Vertrag" } });
    const attached = async () => z.array(z.looseObject({ cells: z.looseObject({ files: z.array(z.string()).optional() }) })).parse((await read()).rows)[0].cells.files ?? [];

    const answer = Promise.withResolvers<void>();
    await page.route("**/api/upload", async (route) => {
      await answer.promise;
      await route.continue();
    });
    await page.goto(`/#page=${db.id}`);
    const row = page.locator(".data-table tbody tr[data-row-id]").first();
    await expect(row).toBeVisible({ timeout: 30_000 });
    const chooser = page.waitForEvent("filechooser");
    await row.locator("td").nth(2).click();
    await row.getByRole("button", { name: "Datei hochladen" }).click();
    await (await chooser).setFiles({ name: "vertrag.txt", mimeType: "text/plain", buffer: Buffer.from(`Hallo ${db.id}`) });
    const uploading = row.getByRole("button", { name: "Wird hochgeladen …" });
    await expect(uploading).toBeVisible();
    if (leave !== "stays") await page.mouse.click(700, 900);
    await page.waitForTimeout(600);
    await expect(uploading).toBeVisible();
    answer.resolve();
    await expect.poll(async () => (await attached()).length, { timeout: 15_000 }).toBe(1);
    await expect(row.getByRole("group", { name: "Anhänge" })).toHaveCount(0);
    await expect(row.locator("td").nth(2)).toContainText("vertrag.txt");
  });
