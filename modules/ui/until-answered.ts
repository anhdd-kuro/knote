const SILENT_MS = 60_000;

export async function untilAnswered<T>(request: (signal: AbortSignal) => Promise<T>, ended: AbortSignal, silentMs = SILENT_MS): Promise<T> {
  const attempt = new AbortController();
  const stop = () => attempt.abort(ended.reason);
  let silent = false;
  const timer = setTimeout(() => {
    silent = true;
    attempt.abort();
  }, silentMs);
  ended.addEventListener("abort", stop, { once: true });
  if (ended.aborted) stop();
  try {
    return await request(attempt.signal);
  } catch (error) {
    if (!silent || ended.aborted) throw error;
  } finally {
    clearTimeout(timer);
    ended.removeEventListener("abort", stop);
  }
  return await untilAnswered(request, ended, silentMs * 2);
}
