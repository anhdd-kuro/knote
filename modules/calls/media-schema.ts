// A call member's media as stored and sent, and how long a member who
// stopped sending keepalives still counts as in the call. Moved out of
// modules/calls/store.ts so a leaf (the guests' extra participants) can
// read a guest's media without importing the whole call store.
import { z } from "zod";

import { STALE_MS } from "@/modules/shared/call-stale";
export { STALE_MS };

const AWAY_MS = 150_000;
declare global {
  var flowplanCallsSince: number | undefined;
}
const STARTED_AT = (globalThis.flowplanCallsSince ??= Date.now());
export const staleBefore = (now = Date.now(), startedAt = STARTED_AT) => now < startedAt + STALE_MS ? Math.min(now - STALE_MS, startedAt - AWAY_MS) : now - STALE_MS;

const streamId = z.string().regex(/^[A-Za-z0-9{}_-]{1,100}$/);
export const mediaSchema = z.object({
  mic: z.boolean(),
  cam: z.boolean(),
  screen: z.boolean(),
  screenAudio: z.boolean().optional(),
  blur: z.boolean().optional(),
  pointers: z.boolean().optional(),
  // This device recognises its person's speech for captions (#1481).
  speech: z.boolean().optional(),
  camStream: streamId.optional(),
  screenStream: streamId.optional(),
});
