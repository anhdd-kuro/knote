// Parts of the app load on demand. One that cannot load (offline) says so in
// its own place and comes by itself once the connection is back; React keeps
// a rejected import for good, so one that rejects takes its whole screen
// down until the page is reloaded (the chat did, through its sidebar).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { installDom } from "./helpers/dom-window";

registerHooks({
  resolve: (name, context, next) =>
    name === "next/error" ? { url: "data:text/javascript,export const catchError=()=>({children})=>children", shortCircuit: true } : next(name, context),
  load: (url, context, next) => (/\.css(\?|$)/.test(url) ? { format: "module", source: "", shortCircuit: true } : next(url, context)),
});

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".tsx") ? [path] : [];
  });

test("every part loaded on demand goes through loadView", () => {
  // The page itself, whose code comes with it: without it there is no page.
  // lazyView itself gets the loadView() call of its callers.
  const page = new Set(["modules/app-shell/ui/app-entry.tsx", "modules/auth/ui/sign-in-entry.tsx", "modules/ui/ui/lazy-view.tsx"]);
  for (const file of page)
    for (const m of readFileSync(file, "utf8").matchAll(/^export const .*dynamic\(.*|^const .*dynamic\(.*/gm)) assert.match(m[0], /dynamic\(\(\) => pageCode\(/, `${file}: tried again after a dropped connection (modules/ui/page-code.ts)`);
  let seen = 0;
  for (const file of [...walk("modules"), ...walk("app"), ...walk("src")]) {
    if (page.has(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const m of source.matchAll(/^(?!\s*(?:\/\/|\*)).*(?<![\w.])(?:dynamic|lazy)\(/gm)) {
      seen++;
      const call = source.slice(m.index, m.index + m[0].length + 120);
      // Related records preload the same retryable promise that React.lazy renders.
      if (file === "modules/databases/ui/related-record.tsx" && source.startsWith("prepareDatabaseView)", m.index + m[0].length)) {
        assert.match(source, /^let databaseView: ReturnType<typeof loadDatabaseView> \| undefined;$/m);
        assert.match(source, /^const prepareDatabaseView = \(\) => \(databaseView \?\?= loadDatabaseView\(\)\);$/m);
        assert.match(source, /^const loadDatabaseView = \(\) => loadView\(\(\) => loadHost\("databaseView"\)\);$/m);
        continue;
      }
      assert.match(call.slice(m[0].length), /^\s*\(\) => loadView\(/, `${file}: ${call}`);
    }
  }
  assert.ok(seen > 150, `${seen} lazy parts found`);
});

test("the app's frame and a database come without the editor", () => {
  // Every module a file loads with it (not types, not on demand).
  const from = new Map<string, string>();
  const queue = ["modules/app-shell/ui/workspace-app.tsx", "modules/screens/ui/database-view.tsx"];
  const fileOf = (name: string, by: string) => {
    const path = name.startsWith("@/") ? name.slice(2) : name.startsWith(".") ? join(dirname(by), name) : "";
    return path && ["", ".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path + end).find((p) => /\.tsx?$/.test(p) && existsSync(p));
  };
  for (let file; (file = queue.shift()); )
    for (const m of readFileSync(file, "utf8").matchAll(/^(?:import|export)\s+(?!type\b)(?:([^;"']*?)\s+from\s+)?["']([^"']+)["']/gm)) {
      // import { type A, type B }: only types.
      const names = /^\{([^}]*)\}$/.exec(m[1]?.trim() ?? "");
      if (names && names[1].split(",").every((n) => !n.trim() || n.trim().startsWith("type "))) continue;
      let way: string = `${m[2]} < ${file}`;
      for (let up: string | undefined = from.get(file); up; up = from.get(up)) way += ` < ${up}`;
      assert.ok(!/^(?:@tiptap\/|prosemirror-|yjs$|y-prosemirror)/.test(m[2]), way);
      const next = fileOf(m[2], file);
      if (next && !from.has(next) && !next.endsWith("workspace-app.tsx")) {
        from.set(next, file);
        queue.push(next);
      }
    }
  assert.ok(from.size > 300, `${from.size} modules`);
});

test("a part that failed offline comes once the connection is back, also when that was before it showed", async (t) => {
  installDom(t, ["Event", "navigator", "location", "localStorage"]);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let online = false;
  t.mock.getter(navigator, "onLine", () => online);
  const { act, createElement, lazy, Suspense } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { loadView } = await import("../modules/ui/ui/load-view");
  const failing = () => {
    const Part = () => createElement("p", null, "Da");
    return async () => {
      if (!online) throw Object.assign(new Error("Failed to load chunk"), { name: "ChunkLoadError" });
      return Part;
    };
  };
  const draw = async (element: React.ReactElement) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(Suspense, { fallback: "…" }, element)));
    const shows = (expected: RegExp) =>
      t.waitFor(async () => {
        await act(async () => {});
        assert.match(host.textContent, expected);
      }, { interval: 5, timeout: 5000 });
    return { shows, close: () => act(async () => root.unmount()) };
  };

  // Shown while offline, then the connection comes back.
  const first = await draw(createElement(lazy(() => loadView(failing()))));
  await first.shows(/offline/i);
  online = true;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await first.shows(/^Da$/);
  await first.close();

  // An extra stays out quietly until then.
  online = false;
  const quiet = await draw(createElement(lazy(() => loadView(failing(), { quiet: true }))));
  await quiet.shows(/^$/);
  online = true;
  await act(async () => { window.dispatchEvent(new Event("online")); });
  await quiet.shows(/^Da$/);
  await quiet.close();

  // Back online before the message shows: the event is missed.
  online = false;
  const early = await loadView(failing());
  online = true;
  const late = await draw(createElement(early.default));
  await late.shows(/^Da$/);
  await late.close();
});
