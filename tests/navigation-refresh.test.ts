import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";

const { refreshNavigation } = await import("../modules/app-shell/ui/shell-data/use-navigation");

const ANSWER_MS = 4000;
type Level = { version: number; next: number | null };
async function list(t: TestContext, hangs: (request: number) => boolean = () => false) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const server = { version: 1, running: 0, most: 0, aborted: 0, requests: 0 };
  const client = new QueryClient();
  const observer = new InfiniteQueryObserver<Level, Error, { pages: Level[] }, string[], number>(client, {
    queryKey: ["account", "a", "w", "de", "navigation", "space"],
    retry: false,
    networkMode: "always",
    initialPageParam: 0,
    getNextPageParam: (last) => last.next,
    queryFn: ({ pageParam, signal }) =>
      new Promise<Level>((resolve, reject) => {
        const request = ++server.requests;
        server.most = Math.max(server.most, ++server.running);
        const { version } = server;
        const timer = hangs(request) ? undefined : setTimeout(() => {
          server.running--;
          resolve({ version, next: pageParam < 2 ? pageParam + 1 : null });
        }, ANSWER_MS);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          server.running--;
          server.aborted++;
          reject(new Error("aborted"));
        });
      }),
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
    refreshes.push(refreshNavigation(client));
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
  const refreshed = refreshNavigation(client);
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
  const refreshed = refreshNavigation(client);
  await pass(30_000);
  assert.deepEqual(shown(), [1]);
  await pass(60_000);
  await refreshed;
  assert.deepEqual([shown(), server.aborted], [[2], 1]);
  stop();
});
