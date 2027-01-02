// Small faults of the settings and the administration (#2060) that no type
// or lint check sees: a ring's sign, a value cut from its unit, an action
// column in the middle of a table.
import { installDom } from "./helpers/dom-window";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Read the language from the English page before loading other UI modules.
await test("monitoring keeps values with units and displays times in 24-hour format", async (t) => {
  installDom(t);
  document.documentElement.lang = "en";
  const { bytes, percent, ms, clock, dateTime } = await import("../modules/settings/ui/admin/monitoring-format");
  const { PAGE_LOCALE } = await import("../modules/i18n/locale-tag");
  assert.equal(PAGE_LOCALE, "en");
  const { setClockPrefLocal } = await import("../modules/ui/clock");
  setClockPrefLocal("12");
  const at = new Date(2026, 3, 7, 18, 3).getTime();
  assert.equal(clock(at), "18:03");
  assert.equal(dateTime(at), "2026-04-07 18:03");
  for (const text of [bytes(12), bytes(31 * 1024 ** 2), bytes(3 * 1024 ** 4), percent(0.42), ms(12), ms(3400)]) assert.match(text, /^[\d.,]+\u00a0\S+$/, text);
});

const { UsageOverview } = await import("../modules/settings/ui/previews");
const { UserSettingsProvider } = await import("../modules/settings/ui/user-context");
const { ResponsiveTable } = await import("../modules/ui/ui/form-primitives");

test("without AI on the instance the quota's ring shows a dash, not the sign for unlimited", () => {
  const workspace = { id: "w", name: "Team", role: "editor", icon: "" } as const;
  const props: ComponentProps<typeof UserSettingsProvider> = {
    boot: {
      workspace, workspaces: [workspace], spaces: [], pages: [], members: [], favorites: [], notifications: [],
      user: { id: "u", name: "Ada", email: "ada@example.test", isAdmin: false, groups: [], disabled: 0, created_at: "" },
    },
    children: null, mutate: async () => ({}), onError: assert.fail, onRefresh: async () => {},
    onWorkspaceExit: () => {}, theme: "system", setTheme: () => {}, describePlace: () => ({ title: "" }),
  };
  const html = renderToStaticMarkup(createElement(UserSettingsProvider, props, createElement(UsageOverview, { quota: null })));
  assert.match(html, /–/);
  assert.doesNotMatch(html, /∞/);
});

test("a table's column of actions, the one without a heading, stands at the row's end", () => {
  const html = renderToStaticMarkup(
    createElement(ResponsiveTable<string>, {
      label: "Tokens",
      rows: ["one"],
      rowKey: (row: string) => row,
      columns: [
        { key: "name", header: "Name", render: (row: string) => row },
        { key: "act", header: "", render: () => createElement("button", null, "Delete") },
      ],
    }),
  );
  assert.match(html, /<th scope="col" class="end"><span class="sr-only">/);
  assert.match(html, /<td[^>]* class="end"><button>Delete/);
  assert.match(html, /<th scope="col">Name/);
});
