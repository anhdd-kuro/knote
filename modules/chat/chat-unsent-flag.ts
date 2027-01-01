// Whether a chat message of this person waits here unsent (modules/chat/chat-outbox.ts):
// in this tab, or kept on this device. Its own small module, because the
// workspace asks it on every page ("Back online, everything sent.") and must
// not load the chat for it.
import { UNSENT_PREFIX } from "@/modules/shared/chat-device-texts";

import { unsentTab } from "@/modules/shared/chat-device-texts";
export { unsentTab, shareUnsentTab } from "@/modules/shared/chat-device-texts";

export function chatUnsentFlag(userId: string, store?: Pick<Storage, "length" | "key"> | null) {
  const prefix = `${UNSENT_PREFIX}${userId}:`;
  for (const [key, list] of unsentTab) if (list.length && key.startsWith(prefix)) return true;
  try {
    // An empty list is never stored.
    const kept = store === undefined ? localStorage : store;
    for (let i = 0; kept && i < kept.length; i++) if (kept.key(i)?.startsWith(prefix)) return true;
  } catch {
    // Storage blocked: the tab's own messages are all there is.
  }
  return false;
}
