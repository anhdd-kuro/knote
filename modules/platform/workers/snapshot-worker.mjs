// db-dialect-scan: sqlite-only file – PostgreSQL is copied by pg_dump.
// Copies the SQLite database in a worker thread, once (started by
// modules/platform/snapshot-thread.ts): `file` into the new file `path`, on a
// read-only connection of its own. "started" says that the thread could
// load, "done" that the copy is complete and closed.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

parentPort.postMessage("started");
const { file, path } = workerData;
const database = new DatabaseSync(file, { readOnly: true });
try {
  // The waiting and syncing of the server's connection (modules/platform/db.ts).
  database.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;");
  database.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
} finally {
  database.close();
}
parentPort.postMessage("done");
