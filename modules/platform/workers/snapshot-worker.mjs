// db-dialect-scan: sqlite-only file – PostgreSQL is copied by pg_dump.
import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";

parentPort.postMessage("started");
const { file, path } = workerData;
const database = new DatabaseSync(file, { readOnly: true });
try {
  database.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;");
  database.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
} finally {
  database.close();
}
parentPort.postMessage("done");
