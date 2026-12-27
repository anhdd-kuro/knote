// Computed-style snapshot of the whole app, and the diff of two snapshots.
// Fork-owned: the proof that a styling change (Tailwind step,
// docs/research/tailwind-v4.md §7) changes nothing on screen. It does not
// depend on fonts or anti-aliasing, so it works on any machine as long as
// both snapshots come from the same one.
//
//   node --import tsx scripts/style-snapshot.mjs snap --out <file.json.gz> [--dist dist] [--only a,b] [--any-build]
//   node scripts/style-snapshot.mjs diff <a.json.gz> <b.json.gz> [--max 20]
//   node --import tsx scripts/style-snapshot.mjs swap --base <folder> [--dist dist] [--browser chromium|webkit|firefox] [--shard 1/4] [--only a,b] [--any-build]
//
// snap starts the production build in --dist (`pnpm run build` → dist,
// default) with an empty data directory (scripts/production-server.mjs)
// and the states' services (startServices: an LDAP directory), seeds an account (scripts/style-snapshot-states.mjs) and opens each state
// in Chromium (scripts/chromium.mjs): the clock stands still, motion is
// reduced, every running animation is finished (infinite ones rewound and
// paused). A state whose page shows an error message ([role="alert"]) fails
// rather than being recorded; a state that is an error message (`alert`) must show exactly
// that one, in its dialog, and no other (unexpectedErrors). It then records, for every element of the document by its DOM
// path (tag names and positions, not classes), getComputedStyle() and the
// border box (getBoundingClientRect, as `box`), the computed style of the
// ::before/::after that have content and of every list item's ::marker. Left out: custom properties, and
// margins – Chrome reports the used value of an `auto` margin of a flex item
// differently from load to load while the box stays where it is; a margin
// that moves something shows in the boxes. Not recorded: <head> (a new
// <link> there changes nothing on screen) and iframes' documents.
//
// snap records the build's commit and id (buildInfo) and refuses a build of
// another commit than the checkout's (--any-build records it anyway, under
// the build's commit); it refuses --only names that are not states. diff prints, per state,
// elements only in one snapshot and the changed properties, grouped by
// (property, before, after); exit code 1 when anything differs – a state in
// only one snapshot, or no state at all, counts – so `diff` of two runs of the same build is the self-check.
//
// A/B across two commits, on one machine:
//   git checkout <A> && pnpm run build && node --import tsx scripts/style-snapshot.mjs snap --out /tmp/a.json.gz
//   git checkout <B> && pnpm run build && node --import tsx scripts/style-snapshot.mjs snap --out /tmp/b.json.gz
//   node scripts/style-snapshot.mjs diff /tmp/a.json.gz /tmp/b.json.gz
import { pinLiveAdmin } from "./style-snapshot-admin.mjs";
export { pinLiveAdmin };
import { request } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createReadStream, createWriteStream, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createGunzip, createGzip } from "node:zlib";
import { finished } from "node:stream/promises";
import { launchChromium } from "./chromium.mjs";
import { startProductionServer } from "./production-server.mjs";
import { z } from "zod";

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const DESKTOP = { viewport: { width: 1280, height: 800 } };

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++)
    if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[i + 1]?.startsWith("--") || argv[i + 1] === undefined ? true : argv[++i];
    else out._.push(argv[i]);
  return out;
}

// ---- in the page ----

function finishAnimations() {
  for (const animation of document.getAnimations()) {
    if (animation.timeline !== document.timeline) continue;
    try {
      const timing = animation.effect?.getComputedTiming?.();
      if (timing && timing.endTime === Infinity) {
        animation.pause();
        animation.currentTime = 0;
      } else animation.finish();
    } catch {}
  }
}

// Runs in the browser: finishes animations, then records the computed style
// of every element. Identical style strings are stored once (`styles`).
export function captureInPage(forSwap = false) {
  for (const animation of document.getAnimations()) {
    if (animation.timeline !== document.timeline) continue;
    try {
      const timing = animation.effect?.getComputedTiming?.();
      if (timing && timing.endTime === Infinity) {
        animation.pause();
        animation.currentTime = 0;
      } else animation.finish();
    } catch {}
  }
  const styles = [];
  const index = new Map();
  const LAID_OUT = /^(grid-template-(columns|rows)|width|height|block-size|inline-size|perspective-origin|transform-origin)$/;
  const ref = (cs, margins = false, skipped = false) => {
    const parts = [];
    for (let i = 0; i < cs.length; i++) {
      const name = cs[i];
      if (!name.startsWith("--") && (margins || !name.startsWith("margin-")) && !(skipped && LAID_OUT.test(name))) parts.push(`${name}:${cs.getPropertyValue(name)}`);
    }
    const text = parts.join("\n");
    let id = index.get(text);
    if (id === undefined) {
      id = styles.length;
      styles.push(text);
      index.set(text, id);
    }
    return id;
  };
  const elements = {};
  const round = (n) => Math.round(n * 100) / 100;
  const walk = (el, path, skipped = false) => {
    const r = el.getBoundingClientRect();
    const own = getComputedStyle(el);
    elements[path] = [ref(own, false, skipped), skipped ? "" : `${round(r.x)},${round(r.y)} ${round(r.width)}×${round(r.height)}`];
    // A list item's marker, whatever its content (`normal` is the counter or
    // bullet of list-style).
    if (own.display.includes("list-item")) elements[`${path}::marker`] = [ref(getComputedStyle(el, "::marker"), false, skipped), ""];
    for (const pseudo of ["::before", "::after"]) {
      const cs = getComputedStyle(el, pseudo);
      if (cs.content !== "none" && cs.content !== "normal") elements[path + pseudo] = [ref(cs, forSwap === true, skipped), ""];
    }
    const seen = {};
    for (const child of el.children) {
      const tag = child.localName;
      if (tag === "head") continue;
      seen[tag] = (seen[tag] || 0) + 1;
      const closed = forSwap === true && el.localName === "details" && !el.open && !(tag === "summary" && seen[tag] === 1);
      walk(child, `${path}>${tag}${seen[tag] > 1 ? `[${seen[tag]}]` : ""}`, skipped || closed);
    }
  };
  walk(document.documentElement, "html");
  return { styles, elements };
}

// ---- snap ----

// A second of silence (16 kHz, 16 bit, mono) in the temporary folder: the
// fake microphone's sound (Chromium's own beeps would light the level meter).
export function silentWav() {
  const samples = 16000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  const file = join(tmpdir(), "flowplan-style-snapshot-silence.wav");
  writeFileSync(file, wav);
  return file;
}

// The names in --only (comma-separated) that are not states.
export function unknownStates(only, states) {
  const names = new Set(states.map((state) => state.name));
  return only.split(",").filter((name) => !names.has(name));
}

async function snap(opts, capture) {
  const { seedSnapshot, startServices, STATES, FIXED_TIME, settle, shownErrors } = await import("./style-snapshot-states.mjs");
  if (opts.only === true) throw new Error("--only needs state names: a,b");
  const onlyNames = z.string().safeParse(opts.only).data;
  const unknown = onlyNames === undefined ? [] : unknownStates(onlyNames, STATES);
  if (unknown.length) throw new Error(`--only: no state ${unknown.map((n) => JSON.stringify(n)).join(", ")}; states: ${STATES.map((s) => s.name).join(", ")}`);
  const only = onlyNames === undefined ? null : new Set(onlyNames.split(","));
  const distDir = z.string().safeParse(opts.dist).data ?? "dist";
  const build = buildInfo(distDir);
  const head = git(["rev-parse", "HEAD"]);
  const stale = staleBuild(build, head);
  if (stale && opts["any-build"] !== true) throw new Error(`${stale}. Build again (pnpm run build), or pass --any-build to record it anyway.`);
  if (stale) console.warn(`WARNING ${stale}; recorded under the build's commit.`);
  if (build.dirty) console.warn("WARNING the build was made from uncommitted changes: the snapshot is marked dirty, not the plain commit.");
  else if (git(["status", "--porcelain", "--untracked-files=no"]))
    console.warn("WARNING the checkout has uncommitted changes: the build may contain them, the snapshot names only the commit.");
  // Services of the states (an LDAP directory), running before the server starts.
  const services = await startServices();
  const server = await startProductionServer({ distDir, env: services.env }).catch(async (e) => {
    await services.stop();
    throw e;
  });
  // Chromium's fake camera and a silent fake microphone for the calls' states
  // (their level meter stays dark), allowed without asking.
  const { browser, error } = await launch(opts.browser, { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${silentWav()}`] });
  if (!browser) {
    await server.stop();
    await services.stop();
    throw new Error(`No browser: ${error}`);
  }
  const headers = { "Accept-Language": "ja-JP,ja;q=0.9" };
  const api = await request.newContext({ baseURL: server.origin, extraHTTPHeaders: headers });
  const result = { meta: { commit: build.commit.slice(0, 12), buildId: build.buildId, builtAt: build.builtAt, dirty: build.dirty, head: head.slice(0, 12), distDir, at: new Date().toISOString() }, states: {} };
  try {
    const ids = await seedSnapshot(api, server.origin, server.data, services);
    const command = async (data) => {
      const response = await api.post("/api/command", { headers: { origin: server.origin }, data });
      if (!response.ok()) throw new Error(`${data.action}: ${response.status()} ${await response.text()}`);
      return response.json();
    };
    const signedIn = await api.storageState();
    signedIn.origins = [{ origin: server.origin, localStorage: [{ name: "flowplan-offline-offer", value: "never" }] }];
    const [part, parts] = (z.string().safeParse(opts.shard).data ?? "1/1").split("/").map(Number);
    if (!(part >= 1 && part <= parts)) throw new Error("--shard needs part/parts: 1/4");
    for (const [index, state] of STATES.entries()) {
      const prepared = state.prepare ? await state.prepare(command, ids, { api, origin: server.origin, data: server.data }).then(() => null, (e) => String(e?.message || e)) : null;
      if ((only && !only.has(state.name)) || index % parts !== part - 1) continue;
      const started = Date.now();
      const open = async (again) => {
        if (again) await state.prepare?.(command, ids, { api, origin: server.origin, data: server.data });
        return record(browser, state, { again, origin: server.origin, ids, signedIn, FIXED_TIME, settle, shownErrors, capture, mobile: opts.browser !== "firefox" });
      };
      result.states[state.name] = prepared ? { error: `prepare: ${prepared}`, styles: [], elements: {} } : await untilStill(open);
      const r = result.states[state.name];
      console.log(`${state.name}: ${r.error ? `ERROR ${r.error}` : `${Object.keys(r.elements).length} elements, ${r.summary ?? `${r.styles.length} styles`}`} (${Date.now() - started} ms)`);
    }
  } finally {
    await api.dispose();
    await browser.close();
    await server.stop();
    await services.stop();
  }
  return result;
}

async function launch(name = "chromium", options) {
  if (name === "chromium") return launchChromium(options);
  const engines = await import("@playwright/test");
  if (name !== "webkit" && name !== "firefox") return { error: `--browser ${name}` };
  const fakeMedia = { "media.navigator.permission.disabled": true, "media.navigator.streams.fake": true };
  return engines[name].launch(name === "firefox" ? { firefoxUserPrefs: fakeMedia } : {}).then((browser) => ({ browser }), (cause) => ({ error: String(cause?.message || cause).split("\n")[0] }));
}

async function record(browser, state, ctx) {
  // Keep the baseline browser's number and date formats. Select Japanese
  // explicitly for the UI, even on test builds that also offer German.
  const locale = state.locale ?? "de-DE";
  const context = await browser.newContext({
    ...(state.phone ? { ...PHONE, isMobile: ctx.mobile } : DESKTOP),
    ...(!!state.userAgent && { userAgent: state.userAgent }),
    ...(!!state.width && { viewport: { width: state.width, height: DESKTOP.viewport.height } }),
    deviceScaleFactor: 1,
    locale,
    timezoneId: "Europe/Berlin",
    colorScheme: state.dark ? "dark" : "light",
    reducedMotion: "reduce",
    extraHTTPHeaders: { "Accept-Language": `${locale},${locale.slice(0, 2)};q=0.9` },
    storageState: state.signedOut ? { cookies: [], origins: [] } : ctx.signedIn,
  });
  if (!state.locale) await context.addCookies([{ name: "flowplan-lang", value: "ja", url: ctx.origin }]);
  // The server's uptime ("läuft seit 2 Min.", settings) depends on when the
  // state comes in the run: answered as a fixed 10 minutes.
  await context.route(/\/api\/(command|health)\b/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/"uptimeSeconds":\s*[\d.]+/g, '"uptimeSeconds":600');
    await route.fulfill({ response, body });
  });
  // The administration's live measurements (pinLiveAdmin), as fixed numbers.
  await context.route(/\/api\/admin(\/(summary|storage|monitoring))?(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    const text = (await response.text()).replace(/"uptimeSeconds":\s*[\d.]+/g, '"uptimeSeconds":600');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return route.fulfill({ response, body: text });
    }
    await route.fulfill({ response, json: pinLiveAdmin(new URL(route.request().url()).pathname, json) });
  });
  try {
    const page = await context.newPage();
    await page.clock.setFixedTime(ctx.FIXED_TIME);
    await state.open(page, ctx);
    await stableLayout(page);
    // A state that ended in an error message is not the state, unless it is exactly the state's message.
    const errors = unexpectedErrors(await ctx.shownErrors(page), state.alert);
    if (errors.length) throw new Error(`shows an error: ${errors.join(" | ")}`);
    if (ctx.capture) return await ctx.capture(page, ctx.again);
    // Twice: an animation finished on the first pass may start another.
    await page.evaluate(captureInPage);
    await ctx.settle(page);
    return await page.evaluate(captureInPage);
  } catch (error) {
    return { error: String(error?.message || error).split("\n")[0], styles: [], elements: {} };
  } finally {
    await Promise.all(context.pages().map((page) => page.unrouteAll({ behavior: "ignoreErrors" })));
    await context.unrouteAll({ behavior: "ignoreErrors" });
    await context.close();
  }
}

// The error messages ({ text, dialog }, shownErrors) a state must not show: all of them, or for a
// state that is an error message (`alert: { dialog, text }`) all but that one – the whole text,
// inside the dialog of that name, exactly once – and a note when it is missing or repeated.
export function unexpectedErrors(errors, alert) {
  const own = (e) => Boolean(alert) && e.dialog === alert.dialog && e.text === alert.text;
  const out = errors.filter((e) => !own(e)).map((e) => `${e.text.slice(0, 120)}${e.dialog ? ` (in "${e.dialog}")` : ""}`);
  const shown = alert ? errors.filter(own).length : 0;
  if (alert && !shown) out.push(`not shown: "${alert.text}" in "${alert.dialog}"`);
  if (shown > 1) out.push(`shown ${shown} times: "${alert.text}" in "${alert.dialog}"`);
  return out;
}

// Waits until the boxes of all elements stay the same for 400 ms (at most
// 10 s): content that arrives late (side panels, measured widths) settles
// before the record.
async function stableLayout(page) {
  const layout = () =>
    page.evaluate(() => {
      let sum = 0;
      for (const el of document.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        sum = (sum * 31 + r.x * 7 + r.y * 13 + r.width * 17 + r.height * 19) % 1e12;
      }
      return `${document.querySelectorAll("*").length}:${sum}`;
    });
  const deadline = Date.now() + 10_000;
  let last = await layout();
  while (Date.now() < deadline) {
    await page.waitForTimeout(400);
    const next = await layout();
    if (next === last) return;
    last = next;
  }
}

function git(argv) {
  try {
    return execFileSync("git", argv, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// Read the metadata packaged by scripts/package-start.mjs. The checkout
// may have moved to a different commit since this build was made.
export function buildInfo(distDir, root = process.cwd()) {
  const dir = join(root, distDir);
  const read = (file) => {
    try {
      return readFileSync(join(dir, file), "utf8");
    } catch {
      return "";
    }
  };
  const meta = JSON.parse(read("start-build.json") || "{}");
  return { commit: meta.commit ?? "", buildId: read("BUILD_ID").trim(), builtAt: meta.builtAt ?? "", dirty: meta.dirty === "1" };
}

// Why the build does not belong to the checkout (null when it does).
export function staleBuild(build, head) {
  if (!build.commit) return `the build names no commit (no standalone build, or built without git)`;
  if (!head) return null;
  if (head.startsWith(build.commit) || build.commit.startsWith(head)) return null;
  return `the build is of commit ${build.commit.slice(0, 12)} (built ${build.builtAt || "?"}), the checkout is at ${head.slice(0, 12)}`;
}

export const sheetName = (file) => file.replace(/^.*\//, "").replace(/-[\w-]{8}\.css$/, "");

export function readSheets(client) {
  const sheets = {};
  for (const folder of [client, join(client, "assets")])
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".css"))) {
      const name = sheetName(file);
      if (name in sheets) throw new Error(`two style sheets named ${name} in ${client}`);
      sheets[name] = readFileSync(join(folder, file), "utf8");
    }
  return sheets;
}

export const changedSheets = (base, own) => Object.fromEntries(Object.entries(base).map(([name, css]) => [name, css === own[name] ? null : css]));

function useSheets(base) {
  const own = [...document.querySelectorAll('link[rel="stylesheet"]')];
  const unloaded = own.filter((link) => !link.sheet).map((link) => `${new URL(link.href).pathname} (not loaded)`);
  if (unloaded.length) return unloaded;
  for (const style of document.querySelectorAll("style[data-style-swap]")) style.remove();
  const nameOf = (link) => new URL(link.href).pathname.replace(/^.*\//, "").replace(/-[\w-]{8}\.css$/, "");
  for (const link of own) link.sheet.disabled = Boolean(base) && base[nameOf(link)] !== null;
  if (!base) return [];
  const missing = [];
  for (const link of own) {
    const name = nameOf(link);
    if (base[name] === null) continue;
    if (!(name in base)) {
      missing.push(name);
      continue;
    }
    const style = document.createElement("style");
    style.dataset.styleSwap = name;
    if (link.media) style.media = link.media;
    style.textContent = base[name];
    link.after(style);
    if (!style.sheet?.cssRules.length) missing.push(`${name} (not applied)`);
  }
  return missing;
}

export function remeasureSvgText() {
  const texts = [...document.querySelectorAll("svg text")];
  const kept = texts.map((text) => text.getAttribute("style"));
  for (const text of texts) text.style.setProperty("display", "none", "important");
  document.body.getBoundingClientRect();
  for (const [i, text] of texts.entries()) {
    text.setAttribute("style", kept[i] ?? "");
    if (kept[i] === null) text.removeAttribute("style");
  }
}
function transitionsOff(off) {
  document.querySelector("style[data-style-still]")?.remove();
  if (!off) return;
  const still = document.createElement("style");
  still.dataset.styleStill = "";
  still.textContent = "*, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; }";
  document.head.append(still);
}

const NOT_STILL = "not the same state after the swap";
const RESTLESS = new Set(["math-popover-results"]);
export const mustCompare = (name, error) => error.startsWith(NOT_STILL) && !RESTLESS.has(name);
export async function untilStill(open) {
  const first = await open(0);
  if (!first.error?.startsWith(NOT_STILL)) return first;
  for (let again = 1; again <= 2; again++) {
    const next = await open(again).catch((error) => ({ error: String(error?.message || error) }));
    if (!next.error) return next;
  }
  return first;
}
const firstDifference = (a, b) => {
  const { changes, onlyA, onlyB } = diffSnapshots(a, b).states.state;
  return changes[0] ? changes.slice(0, 3).map((c) => `${c.prop} ${cut(c.a)} → ${cut(c.b)} at ${c.paths[0]}`).join("; ") : (onlyA[0] ?? onlyB[0] ?? "");
};

export const swapWith = (base) => async (page, again = 0) => {
  if (again) {
    await page.waitForTimeout(5000 * again);
    await page.route("**/api/**", () => {});
  }
  const read = async () => {
    await page.evaluate(remeasureSvgText);
    await page.evaluate(async () => {
      document.body.getBoundingClientRect();
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 5000))]);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await stableLayout(page);
    await page.evaluate(finishAnimations);
    await page.evaluate(transitionsOff, false);
    const taken = await page.evaluate(captureInPage, true);
    await page.evaluate(transitionsOff, true);
    return { meta: {}, states: { state: taken } };
  };
  await page.evaluate(transitionsOff, true);
  const own = await read();
  await Promise.allSettled([page.waitForFunction(() => [...document.querySelectorAll('link[rel="stylesheet"]')].every((link) => link.sheet), null, { timeout: 10_000 })]);
  let change;
  for (let round = 0; round < 2; round++) {
    const missing = await page.evaluate(useSheets, base);
    if (missing.length) throw new Error(`no sheet in --base for ${missing.join(", ")}`);
    const other = await read();
    await page.evaluate(useSheets, null);
    const lost = firstDifference(own, await read());
    if (lost) throw new Error(`${NOT_STILL}: ${lost}`);
    change = diffSnapshots(other, own);
    if (!change.total) break;
  }
  const { changes, onlyA, onlyB } = change.states.state;
  return { styles: [], elements: own.states.state.elements, change, summary: change.total ? `${changes.length + onlyA.length + onlyB.length} DIFFERENCES` : "same" };
};

// ---- diff ----

// A snapshot file: gzipped lines, the first { meta }, then one [name, state]
// per state – the whole snapshot as one JSON string is longer than a
// string may be (all states: over 512 MB). A file of one JSON object
// (before) still loads.
export async function save(file, result) {
  const gzip = createGzip();
  const done = finished(gzip.pipe(createWriteStream(file)));
  const write = async (line) => {
    if (!gzip.write(`${line}\n`)) await once(gzip, "drain");
  };
  await write(JSON.stringify({ meta: result.meta }));
  for (const [name, state] of Object.entries(result.states)) await write(JSON.stringify([name, state]));
  gzip.end();
  await done;
}
export async function load(file) {
  const out = { meta: {}, states: {} };
  let first = true;
  for await (const line of createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })) {
    if (!line) continue;
    if (first) {
      first = false;
      const value = JSON.parse(line);
      if (!Array.isArray(value) && value.states) return value;
      out.meta = value.meta ?? {};
      continue;
    }
    const [name, state] = JSON.parse(line);
    out.states[name] = state;
  }
  return out;
}
const parseStyle = (text) => new Map(text.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1)]));

// { states: { name: { onlyA, onlyB, changes: [{ prop, a, b, paths }] , error } }, total }
export function diffSnapshots(a, b) {
  const out = { states: {}, total: 0 };
  const names = new Set([...Object.keys(a.states), ...Object.keys(b.states)]);
  // Nothing compared is no proof of anything.
  if (!names.size) return { ...out, total: 1, error: "no states in either snapshot" };
  for (const name of names) {
    const sa = a.states[name];
    const sb = b.states[name];
    const entry = { onlyA: [], onlyB: [], changes: [] };
    if (!sa || !sb || sa.error || sb.error) {
      entry.error = !sa ? "missing in A" : !sb ? "missing in B" : sa.error || sb.error;
      out.states[name] = entry;
      out.total++;
      continue;
    }
    const groups = new Map();
    const parsed = new Map();
    const style = (snapshot, side, id) => {
      const key = `${side}:${id}`;
      if (!parsed.has(key)) parsed.set(key, parseStyle(snapshot.styles[id]));
      return parsed.get(key);
    };
    for (const [path, [ia, boxA]] of Object.entries(sa.elements)) {
      if (path.startsWith("html>head")) continue;
      if (!(path in sb.elements)) {
        entry.onlyA.push(path);
        continue;
      }
      const [ib, boxB] = sb.elements[path];
      if (sa.styles[ia] === sb.styles[ib] && boxA === boxB) continue;
      const pa = new Map([...style(sa, "a", ia), ["box", boxA]]);
      const pb = new Map([...style(sb, "b", ib), ["box", boxB]]);
      for (const prop of new Set([...pa.keys(), ...pb.keys()])) {
        if (pa.get(prop) === pb.get(prop)) continue;
        const key = `${prop}\u0000${pa.get(prop)}\u0000${pb.get(prop)}`;
        if (!groups.has(key)) groups.set(key, { prop, a: pa.get(prop), b: pb.get(prop), paths: [] });
        groups.get(key).paths.push(path);
      }
    }
    for (const path of Object.keys(sb.elements)) if (!(path in sa.elements) && !path.startsWith("html>head")) entry.onlyB.push(path);
    entry.changes = [...groups.values()].sort((x, y) => y.paths.length - x.paths.length);
    out.states[name] = entry;
    if (entry.onlyA.length || entry.onlyB.length || entry.changes.length) out.total++;
  }
  return out;
}

const cut = (value = "") => (value.length > 100 ? `${value.slice(0, 97)}…` : value);

function printDiff(a, b, max) {
  const result = diffSnapshots(a, b);
  const side = (name, meta) => `${name} commit ${meta.commit || "?"}${meta.dirty ? " (dirty)" : ""} build ${meta.buildId || "?"}${meta.builtAt ? ` built ${meta.builtAt}` : ""}, recorded ${meta.at}`;
  console.log(side("A", a.meta));
  console.log(side("B", b.meta));
  for (const [name, entry] of Object.entries(result.states)) {
    const elements = Object.keys(b.states[name]?.elements ?? {}).length;
    if (entry.error) {
      console.log(`${name}: ERROR ${entry.error}`);
      continue;
    }
    if (!entry.onlyA.length && !entry.onlyB.length && !entry.changes.length) {
      console.log(`${name}: same (${elements} elements)`);
      continue;
    }
    console.log(`${name}: ${entry.onlyA.length} only in A, ${entry.onlyB.length} only in B, ${entry.changes.length} changed properties`);
    for (const path of entry.onlyA.slice(0, max)) console.log(`  - ${path}`);
    for (const path of entry.onlyB.slice(0, max)) console.log(`  + ${path}`);
    for (const change of entry.changes.slice(0, max))
      console.log(`  ${change.prop}: ${cut(change.a)} → ${cut(change.b)} (${change.paths.length}×, e.g. ${change.paths[0]})`);
  }
  if (result.error) console.log(`ERROR ${result.error}`);
  else console.log(result.total ? `${result.total} state(s) differ` : `no differences (${Object.keys(result.states).length} states)`);
  return result.total;
}

// ---- main ----

const opts = import.meta.main ? args(process.argv.slice(2)) : { _: [] };
const [command, ...files] = opts._;
if (command === "snap") {
  if (!z.string().safeParse(opts.out).success) throw new Error("snap needs --out <file.json.gz>");
  const result = await snap(opts);
  await save(opts.out, result);
  const failed = Object.entries(result.states).filter(([, s]) => s.error);
  console.log(`${Object.keys(result.states).length} states → ${opts.out}${failed.length ? `; ${failed.length} failed: ${failed.map(([n]) => n).join(", ")}` : ""}`);
  process.exit(failed.length || !Object.keys(result.states).length ? 1 : 0);
} else if (command === "diff" && files.length === 2) {
  const max = Number(opts.max) || 20;
  process.exit(printDiff(await load(files[0]), await load(files[1]), max) ? 1 : 0);
} else if (command === "swap") {
  const folder = z.string().parse(opts.base);
  const { states } = await snap(opts, swapWith(changedSheets(readSheets(folder), readSheets(join(z.string().safeParse(opts.dist).data ?? "dist", "client")))));
  const all = Object.entries(states);
  const closed = all.filter(([, s]) => s.error), compared = all.filter(([, s]) => s.change), changed = compared.filter(([, s]) => s.change.total);
  for (const [name, { change }] of changed) {
    const { onlyA, onlyB, changes } = change.states.state;
    for (const path of [...onlyA, ...onlyB].slice(0, 20)) console.log(`${name}: in one only: ${path}`);
    for (const c of changes.slice(0, 20)) console.log(`${name}: ${c.prop}: ${cut(c.a)} → ${cut(c.b)} (${c.paths.length}×, e.g. ${c.paths[0]})`);
  }
  for (const [name, { error }] of closed) console.log(`${name}: not compared: ${error}`);
  console.log(`${compared.length} states compared (${compared.reduce((sum, [, s]) => sum + Object.keys(s.elements).length, 0)} elements and pseudo-elements), ${changed.length} differ, ${closed.length} not compared`);
  process.exit(changed.length || closed.some(([name, s]) => mustCompare(name, s.error)) || !compared.length || (opts.only && closed.length) ? 1 : 0);
} else if (command) {
  console.error("Usage: swap --base <the other build's client folder> [--dist dist] [--browser chromium|webkit|firefox] [--shard 1/4] [--only a,b] [--any-build] | snap --out <file> [--dist dist] [--only a,b] [--any-build] | diff <a> <b> [--max n]");
  process.exit(2);
}
