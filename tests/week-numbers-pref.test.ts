// "Kalenderwochen" (#1904, modules/shared/week-numbers-pref.ts): one switch per person
// for the week numbers in the small calendars, off by default, saved on the
// server and delivered with the bootstrap; the numbers are row headers with
// a name of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Identity } from "../modules/shared/types";
process.env.FLOWPLAN_DATA_DIR = mkdtempSync(join(tmpdir(), "flowplan-week-numbers-"));
const { run, id, one } = await import("../modules/platform/db");
const { createWorkspace } = await import("../modules/workspaces/seed");
const { command, bootstrap } = await import("../modules/api/api");
const { commandActionNames } = await import("../modules/api/openapi");
const pref = { ...(await import("../modules/shared/week-numbers-pref")), ...(await import("../modules/ui/week-numbers-pref-client")) };
const { WeekNumberCell, WeekNumberHead } = await import("../modules/ui/ui/week-number");
const { LocaleProvider } = await import("../modules/i18n/ui/i18n");

async function account(name: string): Promise<Identity> {
  const uid = id();
  await run("INSERT INTO users(id,subject,name,email) VALUES(?,?,?,?)", uid, uid, name, `${name}@example.test`);
  return { id: uid, name, email: `${name}@example.test`, groups: [], isAdmin: false, disabled: 0, created_at: "" };
}

test("only an explicit on turns them on", () => {
  for (const value of [1, true, "1"]) assert.equal(pref.weekNumbersOf(value), true, String(value));
  for (const value of [0, false, null, undefined, "", "on", 7, {}]) assert.equal(pref.weekNumbersOf(value), false, String(value));
  assert.equal(pref.weekNumbers(), false);
  pref.setWeekNumbersLocal(true);
  assert.equal(pref.weekNumbers(), true);
  pref.setWeekNumbersLocal(undefined);
  assert.equal(pref.weekNumbers(), false, "a bootstrap without the field means the default");
  assert.ok(commandActionNames.includes("profile.weekNumbers"));
});

test("each person saves their choice; it comes with the bootstrap and is validated", async () => {
  const anna = await account("weeks-anna"),
    ben = await account("weeks-ben");
  const wid = await createWorkspace(anna.id, "Weeks");
  await run("INSERT INTO members VALUES(?,?,?)", wid, ben.id, "editor");
  assert.equal((await bootstrap(anna, wid)).weekNumbers, false, "never chosen: off");
  assert.equal((await one<{ week_numbers: number | null }>("SELECT week_numbers FROM users WHERE id=?", anna.id))?.week_numbers, null);
  assert.deepEqual(await command(anna, { action: "profile.weekNumbers", weekNumbers: true }), { weekNumbers: true });
  assert.equal((await bootstrap(anna, wid)).weekNumbers, true);
  assert.equal((await bootstrap(ben, wid)).weekNumbers, false, "only for that person");
  for (const bad of ["on", "", null, 1, undefined, {}]) await assert.rejects(() => command(anna, { action: "profile.weekNumbers", weekNumbers: bad }));
  assert.equal((await bootstrap(anna, wid)).weekNumbers, true, "a rejected value changes nothing");
  await command(anna, { action: "profile.weekNumbers", weekNumbers: false });
  assert.equal((await bootstrap(anna, wid)).weekNumbers, false);
});

test("the numbers are row headers, by the week's first day", () => {
  const render = (props: ComponentProps<typeof LocaleProvider>) => renderToStaticMarkup(createElement(LocaleProvider, props));
  const cell = (locale: "de" | "en", first: "monday" | "sunday", day = "2027-01-03") =>
    render({ locale, children: createElement(WeekNumberCell, { day, first, className: "w" }) });
  // 3 January 2027 is a Sunday: the last day of ISO week 53, the first of
  // the second week where weeks start on Sunday.
  assert.equal(cell("de", "monday"), '<th scope="row" class="w" aria-label="KW 53">53</th>');
  assert.equal(cell("en", "sunday"), '<th scope="row" class="w" aria-label="Week 2">2</th>');
  const head = render({ locale: "de", children: createElement(WeekNumberHead, { className: "w" }) });
  assert.match(head, /^<th scope="col"[^>]*abbr="Kalenderwoche"[^>]*>KW<\/th>$/);
});

test("the small calendars all follow the switch; the big ones keep their own", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  for (const path of ["modules/ui/ui/calendar-grid.tsx", "modules/scheduling/ui/sidebar-calendar.tsx", "modules/home/ui/widgets.tsx"]) assert.match(read(path), /useWeekNumbers\(\)/, path);
  for (const path of ["modules/screens/ui/database-calendar.tsx", "modules/screens/ui/all-calendars.tsx"]) assert.doesNotMatch(read(path), /useWeekNumbers/, path);
});
