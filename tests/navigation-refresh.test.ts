import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";

const { followNavigation, refreshNavigation } = await import("../modules/app-shell/ui/shell-data/use-navigation");
const { untilAnswered } = await import("../modules/ui/until-answered");

const ANSWER_MS = 4000;
type Level = { version: number; next: number | null };
async function list(t: TestContext, hangs: (request: number) => boolean = () => false, { pages, answerMs } = { pages: 3, answerMs: ANSWER_MS }) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const server = { version: 1, running: 0, most: 0, aborted: 0, requests: 0, fails: false };
  const client = new QueryClient();
  const observer = new InfiniteQueryObserver<Level, Error, { pages: Level[] }, string[], number>(client, {
    queryKey: ["account", "a", "w", "de", "navigation", "space"],
    retry: false,
    networkMode: "always",
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    queryFn: async ({ pageParam, signal: ended }) => await untilAnswered((signal) =>
      new Promise<Level>((resolve, reject) => {
        const request = ++server.requests;
        server.most = Math.max(server.most, ++server.running);
        const { version } = server;
        const timer = hangs(request) ? undefined : setTimeout(() => {
          server.running--;
          if (server.fails) reject(new Error("failed"));
          else resolve({ version, next: pageParam < pages - 1 ? pageParam + 1 : null });
        }, answerMs);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          server.running--;
          server.aborted++;
          reject(new Error("aborted"));
        });
      }), ended),
  });
  const stop = observer.subscribe(() => {});
  const pass = async (ms: number) => {
    for (let left = ms; left > 0; left -= 500) {
      t.mock.timers.tick(500);
      for (let i = 0; i < 3; i++) await setImmediate();
    }
  };
  const shown = () => observer.getCurrentResult().data?.pages.map((page) => page.version);
  return { server, client, observer, pass, shown, stop: () => { stop(); client.clear(); } };
}

test("signals faster than the answers: the rows follow, nothing is aborted, and Load more is reachable in between", async (t) => {
  const { server, client, observer, pass, shown, stop } = await list(t);
  await pass(ANSWER_MS);
  const more = observer.fetchNextPage();
  await pass(ANSWER_MS);
  await more;
  assert.deepEqual(shown(), [1, 1]);
  const refreshes: Promise<void>[] = [];
  const seen = new Set<number | undefined>();
  let idle = 0;
  for (let signal = 0; signal < 16; signal++) {
    server.version++;
    refreshes.push(followNavigation(client));
    for (let half = 0; half < 10; half++) {
      await pass(500);
      seen.add(shown()?.[0]);
      if (!observer.getCurrentResult().isFetching) idle++;
    }
  }
  assert.equal(server.aborted, 0, "aborted requests");
  assert.equal(server.most, 1, "requests at a time");
  assert.ok(seen.size > 4, `the rows changed ${seen.size - 1} times in 80 s`);
  assert.ok(idle > 40, `not fetching for ${idle / 2} of 80 s`);
  await pass(40_000);
  await Promise.all(refreshes);
  assert.deepEqual(shown(), [server.version, server.version], "the last signal is not lost");
  const { requests } = server;
  await pass(60_000);
  assert.equal(server.requests, requests, "and it ends");
  stop();
});

test("a list that was being read when the signal came is read once more, not aborted", async (t) => {
  const { server, client, pass, shown, stop } = await list(t);
  await pass(1000);
  server.version = 2;
  const refreshed = followNavigation(client);
  await pass(ANSWER_MS);
  assert.deepEqual([shown(), server.aborted], [[1], 0]);
  await pass(20_000);
  await refreshed;
  assert.deepEqual([shown(), server.aborted, server.requests], [[2], 0, 2]);
  stop();
});

test("an answer that never comes does not end the refreshes", async (t) => {
  const { server, client, pass, shown, stop } = await list(t, (request) => request === 2);
  await pass(ANSWER_MS);
  server.version = 2;
  const refreshed = followNavigation(client);
  await pass(30_000);
  assert.deepEqual(shown(), [1]);
  await pass(60_000);
  await refreshed;
  assert.deepEqual([shown(), server.aborted], [[2], 1]);
  stop();
});

test("seven loaded pages of 9 s each: the refresh ends, because it makes progress", async (t) => {
  const { server, client, observer, pass, shown, stop } = await list(t, undefined, { pages: 7, answerMs: 9000 });
  await pass(9000);
  for (let page = 1; page < 7; page++) {
    const more = observer.fetchNextPage();
    await pass(9000);
    await more;
  }
  assert.equal(shown()?.length, 7);
  server.version = 2;
  const refreshed = followNavigation(client);
  await pass(66_000);
  assert.deepEqual([shown(), server.aborted], [[2, 2, 2, 2, 2, 2, 2], 0]);
  await refreshed;
  assert.equal(observer.getCurrentResult().isFetching, false);
  stop();
});

test("one of several pages never answers: only that request is sent again", async (t) => {
  const { server, client, observer, pass, shown, stop } = await list(t, (request) => request === 5);
  await pass(ANSWER_MS);
  for (let page = 1; page < 3; page++) {
    const more = observer.fetchNextPage();
    await pass(ANSWER_MS);
    await more;
  }
  server.version = 2;
  const refreshed = followNavigation(client);
  await pass(75_000);
  await refreshed;
  assert.deepEqual([shown(), server.aborted, server.requests], [[2, 2, 2], 1, 7]);
  stop();
});

const opened = async (t: TestContext, hangs?: (request: number) => boolean) => {
  const tab = await list(t, hangs);
  await tab.pass(ANSWER_MS);
  return tab;
};
test("new workspace data stops Load more and every running reading; an answer from before never shows", async (t) => {
  const { server, client, observer, pass, shown, stop } = await opened(t);
  const more = observer.fetchNextPage();
  await pass(1000);
  server.version = 2;
  const refreshed = refreshNavigation(client);
  await pass(ANSWER_MS);
  assert.deepEqual([shown(), server.aborted, server.requests], [[2], 1, 3]);
  await Promise.all([more, refreshed]);
  stop();
});

test("new workspace data during the refresh of a content signal stops it, and the remembered signal is not lost", async (t) => {
  const { server, client, pass, shown, stop } = await opened(t);
  const followed = followNavigation(client);
  await pass(1000);
  const remembered = followNavigation(client);
  server.version = 2;
  const refreshed = refreshNavigation(client);
  const seen = new Set<number | undefined>();
  for (let i = 0; i < 80; i++) {
    await pass(500);
    seen.add(shown()?.[0]);
  }
  assert.deepEqual([[...seen], server.aborted, server.requests], [[1, 2], 1, 4]);
  await Promise.all([followed, remembered, refreshed]);
  stop();
});

test("when the reading after new workspace data fails, Load more's answer from before does not show either", async (t) => {
  const { server, client, observer, pass, shown, stop } = await opened(t);
  const more = observer.fetchNextPage();
  await pass(1000);
  server.fails = true;
  const refreshed = refreshNavigation(client);
  await pass(10_000);
  assert.deepEqual([shown(), server.aborted, observer.getCurrentResult().isError], [[1], 1, true]);
  await Promise.all([more, refreshed]);
  stop();
});
