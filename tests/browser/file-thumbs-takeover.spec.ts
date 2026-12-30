import { createServer, request as send, type Server } from "node:http";
import { test, expect, type Page } from "@playwright/test";
import sharp from "sharp";
import { z } from "zod";
import { createdResult } from "../helpers/created-result";

const origin = process.env.TEST_BASE_URL || "http://127.0.0.1:3000";
const bootstrap = z.object({ workspace: z.object({ id: z.string() }), spaces: z.array(z.object({ id: z.string() })).nonempty() });
const uploaded = z.object({ id: z.string() });
const picture = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 60 } } }).jpeg().toBuffer();

async function throughProxy() {
  const state = { build: 1, old: false, down: false, cut: "", asked: [] as string[] };
  const server: Server = createServer((req, res) => {
    if (state.down) {
      req.socket.destroy();
      return;
    }
    const path = req.url ?? "/";
    if (path.startsWith("/api/offline/changes")) {
      res.writeHead(503).end();
      return;
    }
    const files = path.startsWith("/api/files/");
    if (files) state.asked.push(path);
    const headers = { ...req.headers, host: new URL(origin).host, ...(req.headers.origin && { origin }) };
    if (path === "/sw.js") for (const name of ["accept-encoding", "if-none-match", "if-modified-since"]) Reflect.deleteProperty(headers, name);
    const up = send(origin + path, { method: req.method, headers }, (answer) => {
      if (path === "/sw.js") {
        const body: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => body.push(chunk));
        answer.on("end", () => {
          const { "content-length": _, "content-encoding": __, ...rest } = answer.headers;
          const now = Buffer.concat(body).toString();
          const old = now.replace("if (original) return", "if (false) return").replace('"flowplan-small-pictures"', '"unknown"');
          const text = `${state.old ? old : now}\n//${state.build}`;
          if (old.length !== now.length + "false".length - "original".length + "unknown".length - "flowplan-small-pictures".length) res.destroy(new Error("The service worker no longer reads small pictures there."));
          else res.writeHead(200, rest).end(text);
        });
        return;
      }
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
      if (state.cut && path.startsWith(state.cut)) answer.on("end", () => (state.down = true));
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return { state, server, url: `http://127.0.0.1:${port}` };
}

const waitOnDemand = (page: Page) =>
  page.addInitScript(() =>
    window.addEventListener("keep-waiting", () => {
      const start = window.setTimeout.bind(window);
      const held: (() => void)[] = [];
      Object.assign(window, { setTimeout: (run: () => void, ms?: number) => (ms === 50 ? held.push(run) : start(run, ms)) });
      const open = caches.open.bind(caches);
      window.addEventListener("answer", () => {
        caches.open = open;
        Object.assign(window, { setTimeout: start });
        for (const run of held.splice(0)) run();
      });
      caches.open = () => new Promise(() => {});
    }),
  );
const folders: (() => Promise<void>)[] = [];
test.afterEach(async () => {
  for (const remove of folders.splice(0)) await remove();
});
async function setup(page: Page, tag: string) {
  await page.context().addInitScript(() => {
    localStorage.setItem("flowplan-offline-offer", "never");
    localStorage.setItem("flowplan.folder-look", JSON.stringify({ view: "tiles" }));
  });
  await page.request.post(`${origin}/api/auth/demo`, { headers: { origin } });
  const boot = bootstrap.parse(await (await page.request.get(`${origin}/api/bootstrap`)).json());
  const command = async <Input extends { action: string }>(data: Input) => {
    const response = await page.request.post(`${origin}/api/command`, { headers: { origin }, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const upload = async (fields: Record<string, string>, name: string, mimeType: string, buffer: Buffer) => {
    const response = await page.request.post(`${origin}/api/upload`, { headers: { origin }, multipart: { ...fields, file: { name, mimeType, buffer } } });
    expect(response.ok(), await response.text()).toBe(true);
    return uploaded.parse(await response.json()).id;
  };
  await command({ action: "profile.onboarded" });
  const spaceId = boot.spaces[0].id;
  const folder = createdResult(await command({ action: "page.create", workspaceId: boot.workspace.id, spaceId, kind: "folder", title: `Fotos ${tag}` })).id;
  folders.push(async () => {
    await command({ action: "page.delete", pageId: folder });
  });
  const first = await upload({ pageId: folder }, "a-first.jpg", "image/jpeg", await picture(1600, 1200));
  const icon = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#808080" } }).png().toBuffer();
  await Promise.all(Array.from({ length: 60 }, (_, i) => upload({ pageId: folder }, `b-${i}.png`, "image/png", icon)));
  const last = await upload({ pageId: folder }, "z-last.jpg", "image/jpeg", await picture(1600, 1200));
  return { command, upload, spaceId, folder, first, last };
}
const useOffline = (page: Page) =>
  page.evaluate(async () => {
    const user = (await (await fetch("/api/bootstrap")).json()).user.id;
    await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    const { active } = await navigator.serviceWorker.ready;
    const settings = await caches.open("flowplan-settings");
    await settings.put("/__flowplan-offline", Response.json({ user, since: Date.now(), lastRefresh: Date.now() }));
    active?.postMessage({ type: "flowplan-offline" });
  });
const tile = (page: Page, id: string) => page.locator(`.folder-picture img[src*="${id}"], .folder-picture[href*="${id}"] img, a[href*="${id}"] img`).first();
const width = (page: Page, id: string) => tile(page, id).evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0));
const kept = (page: Page) => page.evaluate(async () => (await (await caches.open("flowplan-data-v1")).keys()).map(({ url }) => new URL(url).pathname + new URL(url).search).filter((key) => key.startsWith("/api/files/")));

test("an older service worker that takes the page over never leaves an outdated photo on the device", async ({ page }, info) => {
  const { state, server, url } = await throughProxy();
  state.old = true;
  try {
    const { command, upload, spaceId, folder, first, last } = await setup(page, `${info.project.name}${Date.now()}`);
    await page.goto(`${url}/#page=${folder}`);
    await expect.poll(() => width(page, first), { timeout: 20_000 }).toBeGreaterThan(0);
    await useOffline(page);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await tile(page, last).scrollIntoViewIfNeeded();
    await expect.poll(() => width(page, last)).toBe(1600);
    await expect.poll(() => kept(page)).toContain(`/api/files/${last}`);

    await upload({ purpose: "version", fileId: last }, "z-last.jpg", "image/jpeg", await picture(1200, 1600));
    await command({ action: "protection.set", spaceId, password: "geheim-und-lang", current: "geheim-und-lang" });
    await command({ action: "protection.page", pageId: folder, protected: true });
    await command({ action: "protection.unlock", spaceId, password: "geheim-und-lang" });
    const cdp = await page.context().newCDPSession(page);
    await Promise.all([page.waitForEvent("load"), cdp.send("Page.reload", { ignoreCache: true })]);
    await expect(tile(page, first)).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => width(page, first)).toBeGreaterThan(0);
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBe(null);
    expect(await width(page, last)).toBe(0);

    state.build++;
    state.asked.length = 0;
    state.cut = `/api/files/${last}`;
    await tile(page, last).evaluate(async (image) => {
      const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
      await (await navigator.serviceWorker.getRegistration())?.update();
      await taken;
      image.scrollIntoView();
    });
    await expect.poll(() => state.down).toBe(true);
    await page.waitForTimeout(1500);
    expect((await kept(page)).filter((key) => key.includes(last))).toEqual([]);
    expect(await width(page, last)).not.toBe(1600);
    expect(await width(page, first)).toBe(1600);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("offline use switched on in another tab: the photos of this tab are kept as the originals", async ({ page, context }, info) => {
  const { state, server, url } = await throughProxy();
  try {
    const { upload, folder, first, last } = await setup(page, `${info.project.name}${Date.now()}`);
    await page.goto(`${url}/#page=${folder}`);
    await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(640);
    expect(await width(page, last)).toBe(0);
    const other = await context.newPage();
    await other.goto(`${url}/#settings/devices`);
    await useOffline(other);
    state.asked.length = 0;
    await tile(page, last).scrollIntoViewIfNeeded();
    await expect.poll(() => width(page, last)).toBe(1600);
    await tile(page, first).scrollIntoViewIfNeeded();
    await upload({ purpose: "version", fileId: first }, "a-first.jpg", "image/jpeg", await picture(1200, 1600));
    await expect.poll(() => width(page, first), { timeout: 30_000 }).toBe(1200);
    expect(state.asked.filter((path) => path.includes("w=640"))).toEqual([]);
    await expect.poll(async () => (await kept(page)).filter((key) => key.includes(first) || key.includes(last)).sort()).toEqual([first, last].map((id) => `/api/files/${id}`).sort());

    state.down = true;
    const offline = (id: string) =>
      tile(page, id).evaluate(async (image) => {
        const answer = await fetch(image instanceof HTMLImageElement ? image.src : "", { cache: "no-store" });
        return (await createImageBitmap(await answer.blob())).width;
      });
    expect([await offline(first), await offline(last)]).toEqual([1200, 1600]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("an older service worker without small pictures: new tiles use the originals, also when offline use is switched on elsewhere", async ({ page, context }, info) => {
  const { state, server, url } = await throughProxy();
  try {
    const { folder, first, last } = await setup(page, `${info.project.name}${Date.now()}`);
    await page.goto(`${url}/#page=${folder}`);
    await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(640);
    state.old = true;
    state.build++;
    await page.evaluate(async () => {
      const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
      await (await navigator.serviceWorker.ready).update();
      await taken;
    });
    expect(await width(page, first)).toBe(640);
    await page.reload();
    await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(1600);
    expect(await width(page, last)).toBe(0);
    const other = await context.newPage();
    await other.goto(`${url}/#settings/devices`);
    await useOffline(other);
    state.asked.length = 0;
    await tile(page, last).evaluate((image) => image.scrollIntoView());
    await expect.poll(() => width(page, last)).toBe(1600);
    expect(state.asked.filter((path) => path.includes("w=640"))).toEqual([]);
    await expect.poll(async () => (await kept(page)).filter((key) => key.includes(last))).toEqual([`/api/files/${last}`]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("an older service worker takes over a page with small pictures: a tile that loads at that moment leaves no outdated photo", async ({ page }, info) => {
  const { state, server, url } = await throughProxy();
  try {
    const { command, upload, spaceId, folder, first, last } = await setup(page, `${info.project.name}${Date.now()}`);
    await page.goto(`${url}/#page=${folder}`);
    await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(640);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
    await useOffline(page);
    await page.evaluate(async (path) => (await fetch(path)).blob(), `/api/files/${last}`);
    await expect.poll(() => kept(page)).toContain(`/api/files/${last}`);
    expect(await width(page, last)).toBe(0);

    await upload({ purpose: "version", fileId: last }, "z-last.jpg", "image/jpeg", await picture(1200, 1600));
    await command({ action: "protection.set", spaceId, password: "geheim-und-lang", current: "geheim-und-lang" });
    await command({ action: "protection.page", pageId: folder, protected: true });
    await command({ action: "protection.unlock", spaceId, password: "geheim-und-lang" });
    await expect(tile(page, first)).toBeVisible({ timeout: 20_000 });
    expect(await kept(page)).toContain(`/api/files/${last}`);

    state.old = true;
    state.build++;
    state.cut = `/api/files/${last}`;
    await tile(page, last).evaluate(async (image) => {
      const open = caches.open.bind(caches);
      caches.open = (name) => (name === "flowplan-settings" ? new Promise(() => {}) : open(name));
      const taken = new Promise<void>((resolve) => navigator.serviceWorker.addEventListener("controllerchange", () => {
        image.scrollIntoView();
        resolve();
      }, { once: true }));
      await (await navigator.serviceWorker.getRegistration())?.update();
      await taken;
    });
    await expect.poll(() => state.down, { timeout: 20_000 }).toBe(true);
    await page.waitForTimeout(1500);
    expect((await kept(page)).filter((key) => key.includes(last))).toEqual([]);
    expect(await width(page, last)).not.toBe(1600);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

for (const [when, locked] of [["after", true], ["after", false], ["while the page waits for", true]] as const)
  test(`a loaded tile whose photo is replaced ${when} the takeover by an older service worker leaves no outdated photo, ${locked ? "protected" : "open"} folder`, async ({ page }, info) => {
    const { state, server, url } = await throughProxy();
    try {
      await waitOnDemand(page);
      const { command, upload, spaceId, folder, first } = await setup(page, `${info.project.name}${Date.now()}`);
      await page.goto(`${url}/#page=${folder}`);
      await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(640);
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
      await useOffline(page);
      await page.evaluate(async (path) => (await fetch(path)).blob(), `/api/files/${first}`);
      await expect.poll(() => kept(page)).toContain(`/api/files/${first}`);
      state.old = true;
      state.build++;
      await page.evaluate(async (wait) => {
        if (wait) window.dispatchEvent(new Event("keep-waiting"));
        const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
        await (await navigator.serviceWorker.getRegistration())?.update();
        await taken;
      }, when !== "after");
      if (when === "after") await page.waitForTimeout(1500);
      if (locked) {
        await command({ action: "protection.set", spaceId, password: "geheim-und-lang", current: "geheim-und-lang" });
        await command({ action: "protection.page", pageId: folder, protected: true });
        await command({ action: "protection.unlock", spaceId, password: "geheim-und-lang" });
      }
      await upload({ purpose: "version", fileId: first }, "a-first.jpg", "image/jpeg", await picture(1200, 1600));
      const device = () =>
        page.evaluate(async (path) => {
          const answer = await caches.match(path, { cacheName: "flowplan-data-v1" });
          return answer ? (await createImageBitmap(await answer.blob())).width : 0;
        }, `/api/files/${first}`);
      const size = () => tile(page, first).evaluate((image) => (image instanceof HTMLImageElement ? image.naturalHeight / image.naturalWidth : 0));
      await expect.poll(size, { timeout: 30_000 }).toBeGreaterThan(1);
      state.down = true;
      await page.evaluate(() => window.dispatchEvent(new Event("answer")));
      await page.waitForTimeout(1500);
      expect(await size()).toBeGreaterThan(1);
      expect(await device()).toBe(locked ? 0 : 1200);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

for (const worker of ["an older", "a newer"] as const)
  test(`a photo that is replaced before its tile comes into view loads at once while the page waits for ${worker} service worker`, async ({ page }, info) => {
    const { state, server, url } = await throughProxy();
    try {
      await waitOnDemand(page);
      const { command, upload, spaceId, folder, first, last } = await setup(page, `${info.project.name}${Date.now()}`);
      await page.goto(`${url}/#page=${folder}`);
      await expect.poll(() => width(page, first), { timeout: 20_000 }).toBe(640);
      await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state)).toBe("activated");
      await useOffline(page);
      await page.evaluate(async (path) => (await fetch(path)).blob(), `/api/files/${last}`);
      await expect.poll(() => kept(page)).toContain(`/api/files/${last}`);
      expect(await width(page, last)).toBe(0);
      state.old = worker === "an older";
      state.build++;
      await page.evaluate(async () => {
        window.dispatchEvent(new Event("keep-waiting"));
        const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true }));
        await (await navigator.serviceWorker.getRegistration())?.update();
        await taken;
      });
      await command({ action: "protection.set", spaceId, password: "geheim-und-lang", current: "geheim-und-lang" });
      await command({ action: "protection.page", pageId: folder, protected: true });
      await command({ action: "protection.unlock", spaceId, password: "geheim-und-lang" });
      await upload({ purpose: "version", fileId: last }, "z-last.jpg", "image/jpeg", await picture(1200, 1600));
      await expect.poll(() => tile(page, last).getAttribute("src"), { timeout: 20_000 }).toContain("?v=");
      state.cut = `/api/files/${last}`;
      await tile(page, last).evaluate((image) => image.scrollIntoView());
      await expect.poll(() => width(page, last)).toBe(1200);
      await expect.poll(() => state.down).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("answer")));
      await page.waitForTimeout(1500);
      expect(await width(page, last)).toBe(1200);
      expect((await kept(page)).filter((key) => key.includes(last))).toEqual([]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
