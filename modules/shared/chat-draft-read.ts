import { z } from "zod";
import { deviceStore as here, DRAFT_PREFIX as PREFIX, UNSENT_PREFIX, storedKeys as keys, unsentTab } from "./chat-device-texts";

export const DRAFT_DAYS = 30;
const DAY = 86_400_000;
const composerRef = z.object({ label: z.string(), token: z.string() });
const keptDraft = z.object({ text: z.string().min(1), at: z.number(), refs: z.array(z.unknown()).catch([]) });
type Kept = { text: string; refs: z.infer<typeof composerRef>[]; at: number };
export function parseChatDraft(raw: string | null, now: number): Kept | null {
  if (!raw) return null;
  try {
    const { data } = keptDraft.safeParse(JSON.parse(raw));
    if (!data || now - data.at > DRAFT_DAYS * DAY || data.at - now > DAY) return null;
    const refs = data.refs.flatMap((r) => composerRef.safeParse(r).data ?? []);
    return { text: data.text, refs, at: data.at };
  } catch {
    return null;
  }
}

// Whether forgetChatDrafts() would lose something, of anyone on this device.
export function anyChatDrafts(store = here(), now = Date.now()) {
  if ([...unsentTab.values()].some((list) => list.length)) return true;
  try {
    return !!store && (keys(store, UNSENT_PREFIX).length > 0 || keys(store, PREFIX).some((key) => parseChatDraft(store.getItem(key), now)));
  } catch {
    return false;
  }
}
