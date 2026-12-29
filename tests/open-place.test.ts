// Links to pages and records inside a card over the text (#1876,
// modules/settings-kit/open-place.ts): a vocabulary's explanation, a contact.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { OPEN_PLACE_EVENT, openFromCard, type OpenRequest } from "../modules/settings-kit/open-place";
import { installDom } from "./helpers/dom-window";

const PLACE = "page=00000000-0000-4000-8000-00000000000a";
const HASH = `#${PLACE}`;
const PLAIN = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, button: 0 };
const click = (more: Partial<typeof PLAIN> = {}) => ({ ...PLAIN, ...more });
function app(t: TestContext) {
  installDom(t, ["CustomEvent", "location"]);
  const asked: OpenRequest[] = [];
  const state = { tabs: true };
  window.addEventListener(OPEN_PLACE_EVENT, (event) => {
    if (event instanceof CustomEvent) asked.push(event.detail);
    if (state.tabs) event.preventDefault();
  });
  return { asked, state };
}
function term(side: boolean) {
  const pane = document.createElement("div");
  if (side) pane.className = "split-pane";
  return pane.appendChild(document.createElement("a"));
}

test("a plain click opens the place here, with history", (t) => {
  const { asked } = app(t);
  assert.equal(openFromCard(click(), HASH, term(false)), true);
  assert.equal(location.hash, HASH);
  assert.deepEqual(asked, []);
});

test("in the right frame: in that frame, else in the main view", (t) => {
  const { asked, state } = app(t);
  const origin = term(true);
  assert.equal(openFromCard(click(), HASH, origin), true);
  assert.equal(location.hash, "");
  assert.deepEqual(asked, [{ place: PLACE, mode: "here", origin }]);
  state.tabs = false;
  assert.equal(openFromCard(click(), HASH, origin), true);
  assert.equal(location.hash, HASH);
});

test("modifiers and the middle button as elsewhere", (t) => {
  const { asked, state } = app(t);
  for (const [more, mode] of [
    [{ ctrlKey: true }, "tab"],
    [{ metaKey: true }, "tab"],
    [{ button: 1 }, "tab"],
    [{ metaKey: true, shiftKey: true }, "side"],
    [{ button: 1, shiftKey: true }, "side"],
  ] as const) {
    asked.length = 0;
    assert.equal(openFromCard(click(more), HASH, term(false)), true);
    assert.equal(asked[0].mode, mode);
  }
  // Without tabs of the app, and for Shift or Alt alone: the browser's.
  state.tabs = false;
  assert.equal(openFromCard(click({ ctrlKey: true }), HASH, null), false);
  asked.length = 0;
  assert.equal(openFromCard(click({ shiftKey: true }), HASH, null), false);
  assert.equal(openFromCard(click({ altKey: true }), HASH, null), false);
  assert.deepEqual(asked, []);
  assert.equal(location.hash, "");
});
