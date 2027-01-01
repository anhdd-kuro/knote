// The threads and jobs of modules/platform/worker-pool.ts, apart from it: the
// database ends the threads when its file is replaced (modules/platform/db.ts
// reopenDatabase), and the pool itself reads the database.
import type { Worker, WorkerOptions } from "node:worker_threads";
import type { WorkerJobName } from "./job-worker-registry";

import type { z } from "zod";
export type SerializedError =
  // `upstream`: a failing third-party service (#514, modules/auth/auth.ts).
  | { kind: "http"; status: number; message: string; upstream?: { service: string; host: string } }
  | { kind: "zod"; issues: z.core.$ZodIssue[] }
  | { kind: "error"; message: string; stack?: string }
  // The job tried to write (SQLite's read-only connection, PostgreSQL's
  // read-only transaction): it runs again on the request thread.
  | { kind: "write"; message: string };

export type Job<Result = unknown> = {
  id: number;
  name: WorkerJobName;
  args: unknown[];
  locale: string;
  timeoutMs: number;
  resolve(value: Result): void;
  reject: (error: Error | SerializedError) => void;
  here: () => Promise<Result>;
  quiet?: boolean;
  // Whose job it is (#504): counted against MAX_PER_OWNER.
  owner?: string;
};
export type Slot = { worker: Worker; job: Job | null; ready: boolean; timer: ReturnType<typeof setTimeout> | null; idle: ReturnType<typeof setTimeout> | null };
export type Pool = {
  slots: Set<Slot>;
  queue: Job[];
  next: number;
  broken: boolean;
  stopping: boolean;
  shutdownHooked: boolean;
  // Tests: a stand-in for the worker script, and counters.
  script?: URL | string;
  // Tests: the threads' memory limits (Node's resourceLimits).
  resourceLimits?: WorkerOptions["resourceLimits"];
  started: number;
  completed: number;
};
export const holder: typeof globalThis & { flowplanWorkerPool?: Pool } = globalThis;
export const pool = (): Pool => (holder.flowplanWorkerPool ??= { slots: new Set(), queue: [], next: 1, broken: false, stopping: false, shutdownHooked: false, started: 0, completed: 0 });

// Ends the threads and lets the next jobs start new ones: each holds a
// connection to the database file that was there when it started
// (modules/platform/db.ts reopenDatabase). A request's short work (ifFree) that runs
// meanwhile is done on the request thread instead.
export async function renewWorkers() {
  const p = pool();
  const slots = [...p.slots];
  for (const slot of slots) p.slots.delete(slot);
  await Promise.all(slots.map((slot) => slot.worker.terminate().catch(() => console.error("Failed to terminate worker after the database was replaced"))));
}
