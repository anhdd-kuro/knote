import { rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { one, sql } from "./db";
import { beforeStopping } from "./cluster/runtime";
import { currentTx } from "./db-driver/context";
import { snapshotDatabase } from "./db-restore";
import { errorMessage } from "./error-message";
import { workerCount } from "./worker-pool";

const script = () => join(/* @vite-ignore */ process.cwd(), "modules", "platform", "workers", "snapshot-worker.mjs");

export async function snapshotInThread(path: string) {
  if (sql.name !== "sqlite" || workerCount() === 0 || currentTx()) return await snapshotDatabase(path);
  const main = await one<{ file: string }>("SELECT file FROM pragma_database_list WHERE name='main'"); // sqlite-only
  const started = Date.now();
  const messages = new Set<string>();
  let failure: Error | null = null;
  await beforeStopping(new Promise<void>((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(script(), { workerData: { file: main!.file, path }, execArgv: [], name: "flowplan-backup" });
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      return resolve();
    }
    worker.on("message", (message: string) => messages.add(message));
    worker.on("error", (error) => (failure = error instanceof Error ? error : new Error(String(error))));
    worker.on("exit", () => resolve());
  }));
  if (messages.has("done")) {
    console.log(`Backup: database copied in a worker thread (${Date.now() - started} ms).`);
    return;
  }
  if (messages.has("started")) throw failure ?? new Error("Der Sicherungs-Thread wurde beendet.");
  console.error("Backup thread failed to start, copying on the request thread:", errorMessage(failure));
  rmSync(path, { force: true });
  await snapshotDatabase(path);
}
