// The connection is back after the top bar showed the offline icon
// (modules/offline/calm-offline.ts): messages about it go at once, and once nothing
// waits on this device any more it is said, once. Something the server
// refuses keeps its own note (modules/unsent/ui/unsent-note.tsx), so then nothing
// is claimed here.
export const BACK_ONLINE_CHECK_MS = 700;
export const BACK_ONLINE_GIVE_UP_MS = 60_000;

type Timers<Handle> = { now: () => number; set: (run: () => void, ms: number) => Handle; clear: (handle: Handle) => void };
export const browserTimers: Timers<number> = {
  now: () => Date.now(),
  set: (run, ms) => window.setTimeout(run, ms),
  clear: (handle) => window.clearTimeout(handle),
};

export function backOnline<Handle>({ waiting, onSent }: { waiting: () => boolean; onSent: () => void }, timers: Timers<Handle>) {
  let timer: Handle | null = null;
  const stop = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
  };
  return {
    stop,
    // The connection returned. Asked twice in a row: an editor marks what
    // it still holds a moment later.
    back() {
      stop();
      const until = timers.now() + BACK_ONLINE_GIVE_UP_MS;
      let clear = 0;
      const look = () => {
        timer = null;
        clear = waiting() ? 0 : clear + 1;
        if (clear >= 2) return onSent();
        if (timers.now() < until) timer = timers.set(look, BACK_ONLINE_CHECK_MS);
      };
      timer = timers.set(look, BACK_ONLINE_CHECK_MS);
    },
  };
}
