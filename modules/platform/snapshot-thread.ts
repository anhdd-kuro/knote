// The scheduled backup's copy of the SQLite database, made in a worker
// thread of its own (modules/platform/workers/snapshot-worker.mjs): VACUUM
// INTO on the server's connection held the event loop for the whole copy –
// every request waited, seconds with a database of some hundred megabytes.
// Not a job of the pool (modules/platform/worker-pool.ts): that one ends a job
// after 15 minutes and refuses it while exports fill its queue.
//
// The copy is the state at its start; edits made meanwhile are not in it.
// That is why the instance download and the instance move keep
// snapshotDatabase(): they read more than the database after it.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { one, sql } from "./db";
import { currentTx } from "./db-driver/context";
import { snapshotDatabase } from "./db-restore";
import { errorMessage } from "./error-message";
import { workerCount } from "./worker-pool";

// From the working directory, like the PDF worker (modules/files/pdf-text.ts).
const script = () => join(/* @vite-ignore */ process.cwd(), "modules", "platform", "workers", "snapshot-worker.mjs");

export async function snapshotInThread(path: string) {
  if (sql.name !== "sqlite" || workerCount() === 0 || currentTx()) return await snapshotDatabase(path);
  // Asked on the server's connection, so it waits for a transaction that is
  // open there: the copy holds what that one saves.
  const main = await one<{ file: string }>("SELECT file FROM pragma_database_list WHERE name='main'"); // sqlite-only
  const started = Date.now();
  const messages = new Set<string>();
  let failure: Error | null = null;
  // Until the thread has ended: only then is its copy closed.
  await new Promise<void>((resolve) => {
    let worker: Worker;
    try {
      // execArgv: the script is plain JavaScript and needs no loader of the server.
      worker = new Worker(script(), { workerData: { file: main!.file, path }, execArgv: [], name: "flowplan-backup" });
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      return resolve();
    }
    worker.on("message", (message: string) => messages.add(message));
    worker.on("error", (error) => (failure = error instanceof Error ? error : new Error(String(error))));
    worker.on("exit", () => resolve());
  });
  if (messages.has("done")) {
    // Also what scripts/check-standalone.mjs asks of the packaged server.
    console.log(`Backup: database copied in a worker thread (${Date.now() - started} ms).`);
    return;
  }
  if (messages.has("started")) throw failure ?? new Error("Der Sicherungs-Thread wurde beendet.");
  // It never ran (a missing file in an unusual build, no thread left).
  console.error("Backup thread failed to start, copying on the request thread:", errorMessage(failure));
  rmSync(path, { force: true });
  await snapshotDatabase(path);
}
