import { randomBytes } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { z } from "zod";
import { createdResult } from "../helpers/created-result";
import { tokenResult } from "../helpers/token-result";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const photo = () => sharp(randomBytes(1600 * 1200 * 3), { raw: { width: 1600, height: 1200, channels: 3 } }).jpeg().toBuffer();
const bootstrap = z.object({ workspace: z.object({ id: z.string() }), spaces: z.array(z.object({ id: z.string() })).nonempty() });

async function setup(page: Page, tag: string) {
  await page.request.post("/api/auth/demo", { headers: { origin } });
  const boot = bootstrap.parse(await (await page.request.get("/api/bootstrap")).json());
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post("/api/command", { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  await command({ action: "profile.onboarded" });
  const folder = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId: boot.spaces[0].id, kind: "folder", title: `Fotos ${tag}` })).id;
  const names = ["Strand.jpg", "Wald.jpg"];
  for (const name of names) {
    const response = await page.request.post("/api/upload", { headers: { origin }, multipart: { pageId: folder, file: { name: `${tag} ${name}`, mimeType: "image/jpeg", buffer: await photo() } } });
    expect(response.ok(), await response.text()).toBe(true);
  }
  return { command, folder };
}
const pictures = (page: Page, area: string) =>
  page.locator(`${area} img`).evaluateAll((images) =>
    images.flatMap((image) => (image instanceof HTMLImageElement ? [{ src: image.getAttribute("src") ?? "", natural: image.naturalWidth, shown: Math.max(image.clientWidth, (image.clientHeight * 4) / 3) }] : [])),
  );
async function sharpSmall(page: Page, area: string) {
  await expect.poll(async () => (await pictures(page, area)).filter(({ natural }) => natural > 0).length).toBeGreaterThanOrEqual(2);
  for (const { src, natural, shown } of await pictures(page, area)) {
    expect(src).toMatch(/\/files\/[\w-]+\?w=640$/);
    expect(natural).toBe(640);
    expect(shown * 2).toBeLessThanOrEqual(natural + 24);
  }
}

test("photos of a folder, a share link and Media are small and sharp, and open as the original", async ({ page, browser }, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const tag = `${testInfo.project.name}${Date.now()}`;
  const { command, folder } = await setup(page, tag);
  await page.goto(`/#page=${folder}`);
  await page.getByRole("button", { name: "Kacheln" }).click();
  await sharpSmall(page, ".folder-picture");
  await page.getByRole("button", { name: "Liste", exact: true }).click();
  await sharpSmall(page, ".folder-picture");

  await page.getByRole("link", { name: `${tag} Strand.jpg` }).click();
  const opened = page.getByRole("dialog").locator("img").first();
  await expect.poll(async () => await opened.evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0))).toBe(1600);
  expect(await opened.getAttribute("src")).not.toContain("w=640");
  await page.keyboard.press("Escape");

  await page.goto("/#media");
  await page.locator(".media-library").getByLabel("Dateien suchen").fill(tag);
  await expect(page.locator(".media-thumb img")).toHaveCount(2);
  await sharpSmall(page, ".media-thumb");

  const { token } = tokenResult(await command({ action: "share.create", pageId: folder, role: "viewer", name: "Gast" }));
  const guest = await browser.newContext({ viewport: page.viewportSize() });
  const shared = await guest.newPage();
  await shared.goto(`${origin}/share/${token}`);
  await sharpSmall(shared, ".folder-picture");
  await guest.close();
  expect(errors).toEqual([]);
  await command({ action: "page.delete", pageId: folder });
});
