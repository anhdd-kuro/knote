// The guest page's requests (modules/scheduling/ui/guest-meeting.tsx), and
// what a failed one says about the guest.

import { z } from "zod";

// `own`: Flowplan itself answered (its errors are JSON), not a proxy in
// front of it while the server restarts.
export class GuestAnswerError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly own: boolean,
  ) {
    super(message);
  }
}

const guestFailure = z.instanceof(GuestAnswerError);
const errorBody = z.object({ error: z.string() });

export async function ask<T>(url: string, body?: { t: string; name: string }, signal?: AbortSignal): Promise<T> {
  const r = await fetch(url, body ? { signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { signal, cache: "no-store" });
  const data: T = await r.json().catch(() => ({}));
  if (!r.ok) {
    const body = errorBody.safeParse(data);
    throw new GuestAnswerError(body.data?.error || `HTTP ${r.status}`, r.status, body.success);
  }
  return data;
}

// The page asks every few seconds whether the guest is in: only the server's
// own "no" sends them away. No network, a proxy's error page or too many
// requests say nothing about them – the page goes on asking (null).
export function sentAway(cause: Parameters<typeof guestFailure.safeParse>[0]): "refused" | "ended" | null {
  const e = guestFailure.safeParse(cause).data;
  if (!e?.own) return null;
  return e.status === 404 ? "ended" : e.status === 403 ? "refused" : null;
}
