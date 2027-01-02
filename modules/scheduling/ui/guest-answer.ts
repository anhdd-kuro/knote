// The guest page's requests (modules/scheduling/ui/guest-meeting.tsx), and
// what a failed one says about the guest.
import { tr } from "@/modules/i18n/locale-tag";
import { serverAsk } from "@/modules/platform/server-fetch";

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

export async function ask<T extends object>(url: string, body?: { t: string; name: string }, signal?: AbortSignal): Promise<T> {
  try {
    return await serverAsk<T>(tr, url, body, signal);
  } catch (error) {
    const failure = z.object({ status: z.number(), data: z.unknown() }).safeParse(error);
    if (!(error instanceof Error) || !failure.success) throw error;
    throw new GuestAnswerError(error.message, failure.data.status, errorBody.safeParse(failure.data.data).success);
  }
}

// The page asks every few seconds whether the guest is in: only the server's
// own "no" sends them away. No network, a proxy's error page or too many
// requests say nothing about them – the page goes on asking (null).
export function sentAway(cause: Parameters<typeof guestFailure.safeParse>[0]): "refused" | "ended" | null {
  const e = guestFailure.safeParse(cause).data;
  if (!e?.own) return null;
  return e.status === 404 ? "ended" : e.status === 403 ? "refused" : null;
}
