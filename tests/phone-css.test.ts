// Mistakes of style sheets that only a phone shows, in every one of them.
// (What a `(hover: hover)` block hides: tests/hover-touch.test.ts.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const sheets = ["app", "modules"]
  .flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: "utf8" }).map((file) => `${dir}/${file}`))
  .filter((f) => f.endsWith(".css"))
  .map((file) => ({ file, css: read(file).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")) }));
const line = (css: string, at: number) => css.slice(0, at).split("\n").length;

test("what a finger needs does not wait for (hover: none) alone", () => {
  // An iPad with a trackpad and some Android phones report a hover while the
  // person taps: `(hover: none), (any-pointer: coarse)` (#1354, #1567).
  const found = sheets.flatMap(({ file, css }) =>
    // touch-hover only lets a tap show the hover's look where hover: does not.
    [...css.replace(/@custom-variant touch-hover \{\s*@media \(hover: none\)/, "").matchAll(/@media ([^{]+)\{/g)].filter((m) => /\(hover: none\)/.test(m[1]) && !/pointer: coarse/.test(m[1])).map((m) => `${file}:${line(css, m.index)}`),
  );
  assert.deepEqual(found, []);
});

test("rows right above the keyboard end before the button that hides it", () => {
  // .hide-keyboard-fab lay on the icons of a mail's row and on the send
  // button of the AI's and a call's chat.
  const css = sheets.find((s) => s.file === "app/globals.css")!.css;
  const rule = /html\.keyboard-docked:has\(\.hide-keyboard-fab\) :is\(([^{]*)\) \{\s*padding-right: calc\(var\(--control-touch\)/.exec(css)?.[1] ?? "";
  for (const row of [".mail-compose-foot", ".call-chat-form"]) assert.ok(rule.includes(row), row);
  // The conversation still needs its gap while the call topic has focus.
  const chat = read("modules/chat/ui/chat-composer.tsx");
  assert.ok(chat.includes('const DOCKED_BAR = "[html.keyboard-docked:has(.hide-keyboard-fab)_&]:pr-[calc(var(--control-touch)'));
  assert.match(chat, /place === "call" \? "[^"]+" : DOCKED_BAR/);
  const ai = read("modules/ai/ui/ai-ask.tsx");
  assert.ok(ai.includes('const DOCKED_TOOLS = "[html.keyboard-docked:has(.hide-keyboard-fab)_form:focus-within_&]:pr-[calc(var(--control-touch)'));
  assert.match(ai, /className=\{cn\([^\n]*\bDOCKED_TOOLS\b/);
});

test("nothing is as tall as the screen without its toolbars", () => {
  // On a phone 100vh is the screen with the browser's bars folded away: the
  // end of such a panel lies behind them. dvh is what is really there. A vh
  // line just before the same property in dvh is a fallback.
  const ALLOWED = {
    "modules/calls/ui/call-view.css height: 100vh": "the browser's own full screen has no bars",
    "app/globals.css height: 100vh": "what takes the taps below the keyboard's end, down past the screen",
    "app/globals.css height: 400vh": "the ink's touch shield, larger than any screen",
  } satisfies Record<string, string>;
  const found: string[] = [];
  for (const { file, css } of sheets) {
    for (const m of css.matchAll(/(?<![\w-])((?:min-|max-)?height):([^;{}]*?)\b(\d+)vh\b[^;{}]*;([^;}]*)/g)) {
      if (Number(m[3]) < 80) continue;
      // The last way out of var(…, 100vh) stands beside a smaller limit.
      if (/var\([^)]*,\s*$/.test(m[2])) continue;
      if (m[4].includes(`${m[1]}:`) && m[4].includes("dvh")) continue;
      if (/@media print\s*\{[^@]*$/.test(css.slice(0, m.index))) continue;
      found.push(`${file}:${line(css, m.index)} ${m[1]}: ${(m[2] + m[3]).trim()}vh`);
    }
  }
  assert.deepEqual(
    found.filter((x) => !(x.replace(/:\d+ /, " ") in ALLOWED)),
    [],
  );
});

test("safe areas come from --safe-*, not from env()", () => {
  // The Android app keeps the page clear of the system bars itself and sets
  // --safe-* to 0 there; env() still reports them, and the room doubled (#61).
  // (The displays' own page runs in a television's browser, without --safe-*.)
  const found = sheets.filter(({ file }) => !file.startsWith("modules/displays/web/")).flatMap(({ file, css }) =>
    [...css.matchAll(/^(.*)env\(safe-area-inset/gm)].filter((m) => !/^\s*--safe-(top|right|bottom|left):/.test(m[1])).map((m) => `${file}:${line(css, m.index)}`),
  );
  assert.deepEqual(found, []);
});
