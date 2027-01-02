// A place opened before the app is ready is not lost (modules/shared/early-address.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { EARLY_ADDRESS_SCRIPT, restoreEarlyAddress } from "../modules/shared/early-address";

type Page = Parameters<typeof restoreEarlyAddress>[0] & object;

// A page opened at `hash`, with the head script run.
function opened(hash: string) {
  const listeners: ((e: { newURL: string }) => void)[] = [];
  const location = { hash, pathname: "/", search: "?x=1" };
  const written: string[] = [];
  const page: Page = { location, history: {
    state: { kept: 1 }, length: 1, scrollRestoration: "auto",
    back: assert.fail, forward: assert.fail, go: () => assert.fail(), pushState: () => assert.fail(),
    replaceState: (_state, _title, url) => { written.push(String(url)); },
  } };
  runInNewContext(EARLY_ADDRESS_SCRIPT, { window: page, location, URL, addEventListener: (_name: string, listener: (e: { newURL: string }) => void) => { listeners.push(listener); } });
  const change = (next: string) => {
    location.hash = next;
    for (const listener of listeners) listener({ newURL: `https://flowplan.example/?x=1${next}` });
  };
  return { page, location, written, change };
}

test("a place opened before the app was ready is put back, once", () => {
  const { page, location, written, change } = opened("#home");
  change("#page=1");
  change("#page=2");
  // The router writes the address it started with: no event.
  location.hash = "#home";
  restoreEarlyAddress(page);
  assert.deepEqual(written, ["/?x=1#page=2"]);
  restoreEarlyAddress(page);
  assert.equal(written.length, 1);
});

test("nothing is put back when nothing was lost", () => {
  const untouched = opened("#home");
  restoreEarlyAddress(untouched.page);
  const kept = opened("#home");
  kept.change("#page=1");
  restoreEarlyAddress(kept.page);
  // Another part of the app has set the address since.
  const moved = opened("");
  moved.change("#page=1");
  moved.location.hash = "#inbox";
  restoreEarlyAddress(moved.page);
  const back = opened("#home");
  back.change("#page=1");
  back.change("#home");
  restoreEarlyAddress(back.page);
  for (const { written } of [untouched, kept, moved, back]) assert.deepEqual(written, []);
});
