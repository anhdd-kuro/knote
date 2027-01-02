// Requests of the booking pages (#1655): no session, errors as sentences.
import { z } from "zod";
import { tr } from "@/modules/i18n/locale-tag";
import { serverAsk } from "@/modules/platform/server-fetch";
export class AskError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function ask<T extends object>(path: string, body?: z.core.$loose["in"], signal?: AbortSignal): Promise<T> {
  try {
    return await serverAsk<T>(tr, `/api/book/${path}`, body, signal);
  } catch (error) {
    if (signal?.aborted || !(error instanceof Error)) throw error;
    const status = z.object({ status: z.number() }).safeParse(error).data?.status ?? 0;
    throw new AskError(error.message, status);
  }
}
