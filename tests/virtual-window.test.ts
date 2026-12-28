import { test } from "node:test";
import assert from "node:assert/strict";
import { nextWindow, rowInPlace, rowOffsets, rowRange } from "../modules/ui/virtual-rows";

const PANE = 800;
const offsets = rowOffsets(3000, () => 50);
const at = (now: { start: number; end: number }, top: number) => nextWindow(offsets, now, top, top + PANE, PANE);

test("the window stays while half a screen is drawn on both sides, then moves a whole one", () => {
  let now = at({ start: 0, end: 40 }, 20_000).next;
  assert.deepEqual(now, rowRange(offsets, 19_200, 21_600));
  let moves = 0;
  for (let top = 20_000; top <= 28_000; top += 10) {
    const { next } = at(now, top);
    if (next.start !== now.start) moves++;
    now = next;
    assert.ok(offsets[now.start] <= top - PANE / 2 && offsets[now.end] >= top + PANE * 1.5, `half a screen on both sides at ${top}`);
    assert.ok(offsets[now.end] - offsets[now.start] <= PANE * 3 + 200, `no more than three screens at ${top}`);
  }
  assert.ok(moves >= 15 && moves <= 25, `${moves} moves over ten screens`);
});

test("a jump, a list left behind and a shorter list take the window along", () => {
  const now = at({ start: 0, end: 40 }, 20_000).next;
  assert.deepEqual(at(now, 90_000).next, rowRange(offsets, 89_200, 91_600));
  assert.deepEqual(at(now, 400_000).next, { start: 0, end: 0 });
  assert.deepEqual(at({ start: 0, end: 0 }, 151_300).next, { start: 0, end: 0 });
  const last = at({ start: 0, end: 0 }, 150_500).next;
  assert.deepEqual(last, { start: 2994, end: 3000 });
  assert.deepEqual(at(last, 150_900).next, last);
  assert.deepEqual(at(last, 151_000).next, { start: 0, end: 0 });
  const short = rowOffsets(10, () => 50);
  assert.deepEqual(nextWindow(short, { start: 400, end: 440 }, 0, PANE, PANE).next, { start: 0, end: 10 });
  assert.deepEqual(nextWindow(rowOffsets(0, () => 50), { start: 0, end: 40 }, 0, PANE, PANE).next, { start: 0, end: 0 });
});

test("more records are asked for by the whole screen beyond the visible part, moved or not", () => {
  const now = at({ start: 0, end: 40 }, 20_000).next;
  const later = at(now, 20_200);
  assert.deepEqual(later.next, now);
  assert.equal(later.end, rowRange(offsets, 19_400, 21_800).end);
});

test("a selection whose row went away or was moved goes after the last row before it that stayed", () => {
  const before = ["a", "b", "c", "d", "e"];
  assert.equal(rowInPlace(before, before, "c"), "c");
  assert.equal(rowInPlace(before, ["a", "b", "d", "e"], "c"), "b");
  assert.equal(rowInPlace(before, ["a", "d", "e"], "c"), "a");
  assert.equal(rowInPlace(before, ["d", "e"], "c"), null);
  assert.equal(rowInPlace(before, ["a", "b", "d", "e", "c"], "c"), "b");
  assert.equal(rowInPlace(before, ["c", "a", "b", "d", "e"], "c"), "c");
  assert.equal(rowInPlace(before, ["a", "e", "b", "c", "d"], "c"), "a");
  assert.equal(rowInPlace(before, ["x", "a", "b"], null), null);
});
