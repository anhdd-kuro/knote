// A chat message typed but not sent, kept on this device per account and
// conversation (a thread on its own): the system may end the app in the
// background, and the text was gone. Never for an end-to-end encrypted
// conversation – its text leaves the tab only encrypted; the caller names no
// key there and calls forgetConversationDrafts. Edits of a sent message and
// attachments are not kept. Removed when sent or emptied, on signing out and
// with the offline copy (modules/shared/chat-device-texts.ts).
import { z } from "zod";
import type { ComposerRef } from "./chat-client";
import { deviceStore as here, DRAFT_PREFIX as PREFIX, UNSENT_PREFIX, dropStored as drop, storedKeys as keys, type DeviceStore as Store } from "@/modules/shared/chat-device-texts";
import { unsentKey } from "./chat-outbox";

export { forgetChatDrafts } from "@/modules/shared/chat-device-texts";
import { unsentTab } from "./chat-unsent-flag";

export const DRAFT_DAYS = 30;
export const DRAFTS_PER_ACCOUNT = 50;
export const DRAFT_MAX_CHARS = 20_000;
const DAY = 86_400_000;

export type ChatDraft = { text: string; refs: ComposerRef[] };

const conversation = (userId: string, channelId: string) => `${PREFIX}${userId}:${channelId}`;
export const chatDraftKey = (userId: string, channelId: string, threadId?: string) => conversation(userId, channelId) + (threadId ? `:${threadId}` : "");

const composerRef = z.object({ label: z.string(), token: z.string() });
const keptDraft = z.object({ text: z.string().min(1), at: z.number(), refs: z.array(z.unknown()).catch([]) });
type Kept = ChatDraft & { at: number };
function parse(raw: string | null, now: number): Kept | null {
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

export const draftText = (raw: string | null) => parse(raw, Date.now())?.text ?? null;

export function readChatDraft(key: string, store = here(), now = Date.now()): ChatDraft | null {
  try {
    const raw = store?.getItem(key) ?? null;
    const kept = parse(raw, now);
    if (raw && !kept) store!.removeItem(key);
    return kept && { text: kept.text, refs: kept.refs };
  } catch {
    return null;
  }
}

export function writeChatDraft(key: string, draft: ChatDraft, store = here(), now = Date.now()) {
  if (!store) return;
  try {
    const value = JSON.stringify({ at: now, text: draft.text, refs: draft.refs.filter((r) => draft.text.includes(r.label)) });
    // Too long: nothing rather than an older state of it.
    if (!draft.text.trim() || value.length > DRAFT_MAX_CHARS) return store.removeItem(key);
    if (store.getItem(key) === null) makeRoom(store, key, now);
    store.setItem(key, value);
  } catch {
    // Storage full or blocked: the text is still in the field.
  }
}
// Before another conversation's draft: what is too old goes, of every
// account, and the oldest of this one beyond the limit.
function makeRoom(store: Store, key: string, now: number) {
  const mine = key.slice(0, key.indexOf(":", PREFIX.length) + 1);
  const left: { key: string; at: number }[] = [];
  for (const other of keys(store, PREFIX)) {
    const kept = parse(store.getItem(other), now);
    if (!kept) store.removeItem(other);
    else if (other.startsWith(mine)) left.push({ key: other, at: kept.at });
  }
  left.sort((a, b) => b.at - a.at);
  for (const old of left.slice(DRAFTS_PER_ACCOUNT - 1)) store.removeItem(old.key);
}

// A conversation that is encrypted (now): nothing of it stays, threads included.
export const forgetConversationDrafts = (userId: string, channelId: string, store = here()) => {
  const own = conversation(userId, channelId);
  drop(store, own, (key) => key === own || key.startsWith(`${own}:`));
  const unsent = unsentKey(userId, channelId);
  drop(store, unsent, (key) => key === unsent);
};
// Whether forgetChatDrafts() would lose something, of anyone on this device.
export function anyChatDrafts(store = here(), now = Date.now()) {
  if ([...unsentTab.values()].some((list) => list.length)) return true;
  try {
    return !!store && (keys(store, UNSENT_PREFIX).length > 0 || keys(store, PREFIX).some((key) => parse(store.getItem(key), now)));
  } catch {
    return false;
  }
}
