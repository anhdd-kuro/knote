import { parentPort, workerData } from "node:worker_threads";
import type { Identity } from "../../modules/shared/types";
import { beforeStatements } from "./statement-hook";

const { user, workspaceId, query }: { user: Identity; workspaceId: string; query: string } = workerData;
const port = parentPort!;
const { noteUnknownWrite } = await import("../../modules/platform/db");
await import("../../modules/api/api");
const { withReadMemo } = await import("../../modules/platform/read-memo");
const { memberRole } = await import("../../modules/workspaces/permissions");
const { searchWorkspace } = await import("../../modules/search/search-index");

export type ThreadMessage = { waiting: true } | { found: string[] };
const say = (message: ThreadMessage) => port.postMessage(message);
const search = async () => {
  noteUnknownWrite();
  return await withReadMemo(async () => {
    await memberRole(user, workspaceId);
    return (await searchWorkspace(user, workspaceId, query, { refresh: false })).map((hit) => hit.id);
  });
};
let waited = false;
const unhook = beforeStatements(async (sql) => {
  if (waited || !sql.includes("cache_versions")) return;
  waited = true;
  const go = new Promise((resolve) => port.once("message", resolve));
  say({ waiting: true });
  await go;
});
await search();
unhook();
say({ found: await search() });
port.close();
