import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { z } from "zod";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const CHANGES = 5;

type Command = { action: string; [field: string]: string | undefined };
async function command(page: Page, data: Command) {
  const response = await page.request.post("/api/command", { headers: { origin }, data });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}
async function change(page: Page, boardId: string, edit: (items: Y.Map<Y.Map<unknown>>) => void) {
  const { whiteboard } = await (await page.request.get(`/api/pages/${boardId}`)).json();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Buffer.from(whiteboard.state, "base64"));
  const before = Y.encodeStateVector(doc);
  edit(doc.getMap<Y.Map<unknown>>("items"));
  await command(page, { action: "whiteboard.sync", pageId: boardId, generation: whiteboard.generation, update: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64") });
}
const sticky = (text: string, x: number) => new Y.Map<unknown>(Object.entries({ type: "sticky", text, x, y: 80, w: 120, h: 120, z: 1, fill: "#fff6b6" }));
async function open(page: Page, boardId: string) {
  await page.addInitScript(([key, value]) => {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }, [`flowplan-board-view:${boardId}`, JSON.stringify({ x: 0, y: 0, zoom: 1 })] as const);
  const live = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/whiteboards/${boardId}/cursors`);
  await page.goto(`${origin}/#page=${boardId}`);
  await expect(page.locator("svg.wb-canvas")).toBeVisible({ timeout: 20_000 });
  await live;
}
const saves = (page: Page) => {
  const seen: { update?: string; vector?: string; client?: string }[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().endsWith("/api/command")) return;
    const body = z.looseObject({ action: z.string(), update: z.string().optional(), vector: z.string().optional(), client: z.string().optional() }).safeParse(request.postDataJSON());
    if (body.success && body.data.action === "whiteboard.sync") seen.push(body.data);
  });
  return seen;
};

test("a change reaches the other window without a request of its own, also after a restored version", async ({ page, context }, info) => {
  test.skip(info.project.name === "mobile", "Desktop pointer gestures");
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = await (await page.request.get("/api/bootstrap")).json();
  const board = await command(page, { action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, title: `Push ${Date.now()}`, kind: "whiteboard" });
  const note = `n-${randomUUID()}`;
  await change(page, board.id, (items) => items.set(note, sticky("Startnotiz", 300)));
  const other = await context.newPage();
  await open(page, board.id);
  await open(other, board.id);
  await expect(other.locator(`[data-item="${note}"]`)).toBeVisible();
  await other.waitForTimeout(1500);

  const asked = saves(other);
  for (let i = 0; i < CHANGES; i++) {
    await change(page, board.id, (items) => items.get(note)!.set("text", `Runde ${i}`));
    await expect(other.locator(`[data-item="${note}"]`)).toContainText(`Runde ${i}`);
  }
  expect(asked.length).toBeLessThanOrEqual(1);

  const target = other.locator(`[data-item="${note}"]`);
  const before = (await target.boundingBox())!;
  const from = (await page.locator(`[data-item="${note}"]`).boundingBox())!;
  asked.length = 0;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 160, from.y + from.height / 2 + 90, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await target.boundingBox())!.x - before.x).toBeGreaterThan(120);
  expect(asked.length).toBeLessThanOrEqual(1);

  const versions = z.object({ snapshots: z.array(z.object({ id: z.string() })) }).parse(await (await page.request.get(`/api/pages/${board.id}`)).json()).snapshots;
  await command(page, { action: "snapshot.restore", pageId: board.id, snapshotId: versions.at(-1)!.id });
  for (const window of [page, other]) await expect(window.locator(`[data-item="${note}"]`)).toHaveCount(0);
  const later = `n-${randomUUID()}`;
  await change(page, board.id, (items) => items.set(later, sticky("Nach dem Zurücksetzen", 320)));
  for (const window of [page, other]) await expect(window.locator(`[data-item="${later}"]`)).toContainText("Nach dem Zurücksetzen");
  asked.length = 0;
  for (let i = 0; i < CHANGES; i++) {
    await change(page, board.id, (items) => items.get(later)!.set("text", `Danach ${i}`));
    await expect(other.locator(`[data-item="${later}"]`)).toContainText(`Danach ${i}`);
  }
  expect(asked.length).toBeLessThanOrEqual(1);

  await page.locator(`[data-item="${later}"]`).click();
  const own = saves(page);
  await expect.poll(async () => {
    await page.keyboard.press("ArrowRight");
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    return own.some((save) => save.update && !save.vector);
  }).toBe(true);
  expect(own[0].client).toBeTruthy();
  expect(new Set(own.map((save) => save.client)).size).toBe(1);
  await other.close();
  await command(page, { action: "page.delete", pageId: board.id });
});
