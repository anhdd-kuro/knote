export type LiveRecordsEnv<Timer> = {
  ask: (signal: AbortSignal) => Promise<boolean>;
  other: () => Promise<boolean> | null;
  lost: () => void;
  away: () => boolean;
  gap: number;
  spread: () => number;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => Timer;
  clearTimeout: (timer: Timer) => void;
};

export function liveRecords<Timer>(env: LiveRecordsEnv<Timer>) {
  let wanted = false,
    failed = false,
    held = false,
    stopped = false,
    last = -Infinity,
    day: string | null = null,
    timer: Timer | null = null,
    running: AbortController | null = null;
  const waits = () => stopped || held || env.away();
  const plan = (delay: number) => {
    if (wanted && !running && timer === null && !waits()) timer = env.setTimeout(run, Math.max(delay, last + env.gap - env.now()));
  };
  const run = () => {
    timer = null;
    if (waits()) return;
    const other = env.other();
    const again = () => plan(0);
    if (other) {
      other.then(again, again);
      return;
    }
    wanted = false;
    const mine = new AbortController();
    running = mine;
    const answered = (ok: boolean) => {
      if (running !== mine) return;
      running = null;
      last = env.now();
      if (!ok && failed) env.lost();
      else if (!ok) wanted = true;
      failed = !ok && !failed;
      plan(env.spread());
    };
    env.ask(mine.signal).then(answered, () => answered(false));
  };
  const abort = () => {
    running?.abort();
    running = null;
  };
  return {
    changed: () => {
      wanted = true;
      plan(env.spread());
    },
    back: () => {
      wanted = true;
      plan(0);
    },
    follow: (nowHeld: boolean, today: string) => {
      if (day !== null && day !== today) wanted = true;
      day = today;
      held = nowHeld;
      if (held && running) {
        abort();
        wanted = true;
      }
      plan(0);
    },
    stop: () => {
      stopped = true;
      if (timer !== null) env.clearTimeout(timer);
      abort();
    },
  };
}
