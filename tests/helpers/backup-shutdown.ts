import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

await import("../../modules/api/data-steps");
const { run } = await import("../../modules/platform/db");
const { startInstance } = await import("../../modules/platform/cluster/runtime");
const { leaderDuty } = await import("../../modules/platform/cluster/leader");
const { runScheduledBackup } = await import("../../modules/admin/scheduled-backup");
await run("INSERT INTO instance_state(key,value) VALUES('before','saved')");
await startInstance();
const elsewhere = join(process.env.FLOWPLAN_DATA_DIR!, "cwd");
mkdirSync(join(elsewhere, "modules/platform/workers"), { recursive: true });
writeFileSync(
  join(elsewhere, "modules/platform/workers/snapshot-worker.mjs"),
  `import { DatabaseSync } from "node:sqlite";
import { writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
parentPort.postMessage("started");
writeSync(1, "copying\\n");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
const database = new DatabaseSync(workerData.file, { readOnly: true });
database.exec("VACUUM INTO '" + workerData.path + "'");
database.close();
parentPort.postMessage("done");`,
);
process.chdir(elsewhere);
setInterval(() => {}, 1000);
await leaderDuty("scheduled-backup", async () => {
  await runScheduledBackup(Date.UTC(2026, 11, 1, 3, 0));
});
