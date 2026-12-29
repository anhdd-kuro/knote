import assert from "node:assert/strict";
import { test } from "node:test";
import { liveRecords } from "../modules/tasks/live-records";

const GAP = 5000;
const DAY = "2030-06-03";
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setUp({ spread = 0 } = {}) {
  let now = 0;
  const state = { away: false, other: null as PromiseWithResolvers<boolean> | null, lost: 0 };
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  const requests: { signal: AbortSignal; answer: (ok: boolean) => Promise<void> }[] = [];
  const live = liveRecords<number>({
    ask: (signal) => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      requests.push({ signal, answer: (ok) => (resolve(ok), flush()) });
      return promise;
    },
    other: () => state.other?.promise ?? null,
    lost: () => state.lost++,
    away: () => state.away,
    gap: GAP,
    spread: () => spread,
    now: () => now,
    setTimeout: (fn, ms) => (timers.set(next, { at: now + ms, fn }), next++),
    clearTimeout: (id) => {
      timers.delete(id);
    },
  });
  live.follow(false, DAY);
  const pass = async (ms: number) => {
    now += ms;
    for (const [id, timer] of timers)
      if (timer.at <= now) {
        timers.delete(id);
        timer.fn();
      }
    await flush();
  };
  return { live, state, requests, pass };
}

test("changes during a live request are asked for once, after its answer and the gap", async () => {
  const { live, requests, pass } = setUp();
  live.changed();
  await pass(0);
  for (let i = 0; i < 20; i++) {
    live.changed();
    await pass(1000);
  }
  assert.equal(requests.length, 1);
  assert.equal(requests[0].signal.aborted, false);
  await requests[0].answer(true);
  await pass(GAP - 1);
  assert.equal(requests.length, 1);
  await pass(1);
  assert.equal(requests.length, 2);
  await requests[1].answer(true);
  await pass(10 * GAP);
  assert.equal(requests.length, 2);
});

for (const end of ["answered", "failed"] as const)
  test(`a change waits for another request of the list and is asked for after it – ${end}`, async () => {
    const { live, state, requests, pass } = setUp();
    state.other = Promise.withResolvers<boolean>();
    live.changed();
    await pass(60_000);
    live.changed();
    await pass(60_000);
    assert.equal(requests.length, 0);
    const other = state.other;
    state.other = null;
    if (end === "answered") other.resolve(true);
    else other.reject(new Error("lost"));
    await flush();
    await pass(0);
    assert.equal(requests.length, 1);
  });

test("one lost request is asked again after the gap, a second one gives up until the next change", async () => {
  const { live, state, requests, pass } = setUp();
  live.changed();
  await pass(0);
  await requests[0].answer(false);
  await pass(GAP - 1);
  assert.equal(requests.length, 1);
  await pass(1);
  assert.equal(requests.length, 2);
  assert.equal(state.lost, 0);
  await requests[1].answer(false);
  assert.equal(state.lost, 1);
  await pass(100 * GAP);
  assert.equal(requests.length, 2);
  live.changed();
  await pass(0);
  await requests[2].answer(true);
  await pass(100 * GAP);
  assert.equal(requests.length, 3);
  assert.equal(state.lost, 1);
});

test("a lost request answered at the second try does not count for the next one", async () => {
  const { live, state, requests, pass } = setUp();
  live.changed();
  await pass(0);
  await requests[0].answer(false);
  await pass(GAP);
  await requests[1].answer(true);
  live.changed();
  await pass(GAP);
  await requests[2].answer(false);
  assert.equal(state.lost, 0);
  await pass(GAP);
  assert.equal(requests.length, 4);
});

test("hidden or offline: nothing is asked, also not again after a loss, until the tab is back", async () => {
  const { live, state, requests, pass } = setUp();
  live.changed();
  await pass(0);
  state.away = true;
  await requests[0].answer(false);
  live.changed();
  live.follow(false, "2030-06-04");
  live.follow(true, "2030-06-04");
  live.follow(false, "2030-06-04");
  await pass(100 * GAP);
  assert.equal(requests.length, 1);
  state.away = false;
  live.back();
  await pass(0);
  assert.equal(requests.length, 2);
});

test("a tab hidden between the change and its request asks when it is back", async () => {
  const { live, state, requests, pass } = setUp({ spread: 800 });
  live.changed();
  state.away = true;
  await pass(800);
  assert.equal(requests.length, 0);
  state.away = false;
  live.back();
  await pass(0);
  assert.equal(requests.length, 1);
});

test("while the list is held the running request is dropped and asked again afterwards", async () => {
  const { live, requests, pass } = setUp();
  live.changed();
  await pass(0);
  live.follow(true, DAY);
  assert.equal(requests[0].signal.aborted, true);
  await requests[0].answer(true);
  live.changed();
  await pass(100 * GAP);
  assert.equal(requests.length, 1);
  live.follow(false, DAY);
  await pass(0);
  assert.equal(requests.length, 2);
});

test("a new day asks once, the same day never", async () => {
  const { live, requests, pass } = setUp();
  live.follow(false, DAY);
  await pass(100 * GAP);
  assert.equal(requests.length, 0);
  live.follow(false, "2030-06-04");
  live.follow(false, "2030-06-04");
  await pass(0);
  await requests[0].answer(true);
  await pass(100 * GAP);
  assert.equal(requests.length, 1);
});

test("a change waits its random part of a second, the return to the tab does not", async () => {
  const { live, requests, pass } = setUp({ spread: 700 });
  live.changed();
  live.changed();
  await pass(699);
  assert.equal(requests.length, 0);
  await pass(1);
  assert.equal(requests.length, 1);
  await requests[0].answer(true);
  await pass(GAP);
  live.back();
  await pass(0);
  assert.equal(requests.length, 2);
});

test("after stop nothing is asked and the running request ends", async () => {
  const { live, state, requests, pass } = setUp();
  live.changed();
  await pass(0);
  live.stop();
  assert.equal(requests[0].signal.aborted, true);
  await requests[0].answer(false);
  live.back();
  live.changed();
  await pass(100 * GAP);
  assert.equal(requests.length, 1);
  assert.equal(state.lost, 0);
});
