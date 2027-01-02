import assert from "node:assert/strict";
import test from "node:test";
import { MailRuntime } from "../modules/mail/ui/runtime";

async function undo(found: number[][], uidPlus = true, restored = "11:12") {
  const runtime = new MailRuntime({ relay: "/x", ai: false, share: false, serial: false, icons: false, fetch: null, oauth: { microsoft: null }, connections: 4, dailyMb: 0 }, "me");
  const moves: string[] = [];
  const removed: number[][] = [];
  const refreshed: string[] = [];
  const client = {
    selected: { uidValidity: 42 },
    move: async (uids: string, folder: string) => {
      moves.push(`${uids} to ${folder}`);
      if (!uidPlus) return null;
      return { name: "COPYUID", args: ["42", uids, folder === "INBOX" ? restored : "7:8"] };
    },
    search: async () => found.shift() ?? [],
  };
  Object.assign(runtime, {
    exclusive: <T>(_account: string, work: (c: typeof client) => Promise<T>) => work(client),
    ensureSelected: async () => undefined,
    listed: (_account: string, _folder: string, uid: number) => ({ messageId: `<mail-${uid}@example.test>`, flags: [] }),
    cacheFor: async () => ({ removeMessages: async (_folder: string, uids: number[]) => { removed.push(uids); } }),
    reloadList: (_account: string, folder: string) => { refreshed.push(folder); },
  });
  const moved = await runtime.move("account", "INBOX", [1, 2], "Archive");
  assert.ok(moved);
  const complete = await runtime.moveBack(moved);
  return { complete, moves, removed, refreshed, changes: runtime.getSnapshot().movedBack };
}

test("undo restores and refreshes the remaining mail but reports the missing one", async () => {
  assert.deepEqual(await undo([[8]]), {
    complete: false,
    moves: ["1:2 to Archive", "8 to INBOX"],
    removed: [[1, 2], [8]],
    refreshed: ["Archive", "INBOX"],
    changes: 1,
  });
  assert.equal((await undo([[7, 8]])).complete, true);
});

test("a message disappears after the search and MOVE confirms only one restored message", async () => {
  assert.equal((await undo([[7, 8]], true, "11")).complete, false);
});

test("undo without COPYUID counts distinct recovered messages", async () => {
  assert.equal((await undo([[7], []], false)).complete, false);
  assert.equal((await undo([[7], [7]], false)).complete, false);
  assert.equal((await undo([[7], [8]], false)).complete, true);
  const missing = await undo([[], []], false);
  assert.equal(missing.complete, false);
  assert.deepEqual(missing.moves, ["1:2 to Archive"]);
  assert.equal(missing.changes, 0);
});
