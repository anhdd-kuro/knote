import fs, { mkdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

const during = process.env.STOP_DURING;
const say = (line: string) => process.stdout.write(`${line}\n`);
if (during === "sealing") {
  const createReadStream = fs.createReadStream;
  fs.createReadStream = ((path: string, options?: Parameters<typeof createReadStream>[1]) => {
    if (!/backup-scheduled-/.test(path)) return createReadStream(path, options);
    say("stop now");
    return Readable.from(
      (async function* () {
        await sleep(6000);
        yield* createReadStream(path, options);
      })(),
    );
  }) as typeof createReadStream;
  syncBuiltinESMExports();
}
if (process.env.STOP_REFUSES_MARKER) {
  const rename = fs.renameSync,
    remove = fs.rmSync;
  const refuse = (path: Parameters<typeof fs.rmSync>[0]) => {
    if (/\/exit-[^/]*\.json$/.test(String(path))) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
  };
  fs.renameSync = (from, to) => {
    refuse(to);
    rename(from, to);
  };
  fs.rmSync = (path, options) => {
    refuse(path);
    remove(path, options);
  };
  syncBuiltinESMExports();
}
if (during === "placement" || during === "copy, placement") {
  const rename = fs.renameSync,
    copyFile = fs.promises.copyFile;
  fs.renameSync = (from, to) => {
    if (/backup-scheduled-/.test(String(from)) && /\/backups\//.test(String(to))) throw Object.assign(new Error("EXDEV: cross-device link not permitted"), { code: "EXDEV" });
    rename(from, to);
  };
  fs.promises.copyFile = async (from, to) => {
    say(during === "placement" ? "stop now" : "placing");
    await sleep(3000);
    await copyFile(from, to);
  };
  syncBuiltinESMExports();
}

await import("../../modules/api/data-steps");
const { startRestartTracker } = await import("../../modules/platform/restarts/tracker");
startRestartTracker();
const { run } = await import("../../modules/platform/db");
const { shuttingDown, startInstance } = await import("../../modules/platform/cluster/runtime");
const { leaderDuty } = await import("../../modules/platform/cluster/leader");
const { runScheduledBackup } = await import("../../modules/admin/scheduled-backup");
await run("INSERT INTO instance_state(key,value) VALUES('before','saved')");
const backup = () => runScheduledBackup(Date.UTC(2026, 11, 1, 3, 0));
await startInstance({
  async drainServer() {
    if (during === "drain") await backup();
  },
});
const elsewhere = join(process.env.FLOWPLAN_DATA_DIR!, "cwd");
mkdirSync(join(elsewhere, "modules/platform/workers"), { recursive: true });
writeFileSync(
  join(elsewhere, "modules/platform/workers/snapshot-worker.mjs"),
  `import { DatabaseSync } from "node:sqlite";
import { writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
parentPort.postMessage("started");
if (${during === "copy" || during === "copy, placement" || during === "drain"}) {
  if (${during === "copy" || during === "copy, placement"}) writeSync(1, "stop now\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
}
const database = new DatabaseSync(workerData.file, { readOnly: true });
database.exec("VACUUM INTO '" + workerData.path + "'");
database.close();
parentPort.postMessage("done");`,
);
process.chdir(elsewhere);
process.on("SIGTERM", async () => {
  await sleep(300);
  const round = await leaderDuty("another", async () => "started");
  say(`stopping: ${shuttingDown()}, new round: ${round ?? "none"}`);
});
setInterval(() => {}, 1000);
if (during === "drain") say("stop now");
else
  await leaderDuty("scheduled-backup", async () => {
    await backup();
  });
