import type { DatabaseSync } from "node:sqlite";

type StorageState = {
  flowplanStorage?: {
    loops: number;
    working: Map<string, Promise<void>>;
    waitingLarge: number;
    again: boolean;
    // modules/platform/storage.ts kickStorage(), which needs the database itself.
    kick: () => void;
    timer?: ReturnType<typeof setInterval>;
    prune?: ReturnType<typeof setInterval>;
    pruneSoon?: ReturnType<typeof setTimeout>;
    pruning?: boolean;
    unlisten?: () => void;
    settled?: PromiseWithResolvers<void>;
    hydrated?: Promise<void>;
  };
};
const holder: typeof globalThis & StorageState = globalThis;
export const state: StorageState = holder;

// The database is closed and opened again (modules/platform/db.ts, reopenDatabase).
export function stopStorage() {
  const s = state.flowplanStorage;
  if (s?.timer) clearInterval(s.timer);
  if (s?.prune) clearInterval(s.prune);
  if (s?.pruneSoon) clearTimeout(s.pruneSoon);
  s?.unlisten?.();
  state.flowplanStorage = undefined;
}

// The function the queue's triggers call on SQLite. The triggers stay in the
// file, the function belongs to the connection: modules/platform/db.ts, db() registers it
// as soon as the file is open, whatever becomes of setupStorage() – without
// it every write to files fails ("no such function: storage_kick").
// A trigger cannot wait for the commit; the kick runs after the current
// synchronous transaction has finished.
export function registerStorageKick(d: DatabaseSync) {
  d.function("storage_kick", () => {
    setImmediate(() => state.flowplanStorage?.kick());
    return null;
  });
}
