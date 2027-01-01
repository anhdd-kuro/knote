// Where this device keeps chat texts that did not go out – drafts
// (modules/chat/chat-drafts.ts) and unsent messages (modules/chat/chat-outbox.ts)
// – and how to forget them: signing out (modules/auth/ui/sign-out.ts) and the
// offline copy (modules/offline/ui/offline.ts) do, and neither may import the
// chat. What only the tab holds, the chat forgets itself (onForgetUnsent): as
// long as it is not loaded, the tab holds nothing.
export const DRAFT_PREFIX = "flowplan-chat-draft:";
export const UNSENT_PREFIX = "flowplan-chat-unsent:";
export type DeviceStore = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

export const deviceStore = (): DeviceStore | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};
export const storedKeys = (store: DeviceStore, prefix: string) => {
  const out: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) out.push(key);
  }
  return out;
};
export const dropStored = (store: DeviceStore | null, prefix: string, only?: (key: string) => boolean) => {
  try {
    if (store) for (const key of storedKeys(store, prefix)) if (!only || only(key)) store.removeItem(key);
  } catch {
    // Storage blocked: it holds nothing this page could read either.
  }
};

const inTab = new Set<(prefix: string) => void>();
export const onForgetUnsent = (forget: (prefix: string) => void) => {
  inTab.add(forget);
};

// Of one account, or of everyone on this device (signing out).
// What was not sent goes with them.
export const forgetChatDrafts = (userId?: string, store = deviceStore()) => {
  dropStored(store, userId ? `${DRAFT_PREFIX}${userId}:` : DRAFT_PREFIX);
  const unsent = userId ? `${UNSENT_PREFIX}${userId}:` : UNSENT_PREFIX;
  dropStored(store, unsent);
  for (const forget of inTab) forget(unsent);
};

// The outbox's messages of this tab, handed over when it loads: until then the
// tab holds none.
export let unsentTab: ReadonlyMap<string, readonly unknown[]> = new Map();
export const shareUnsentTab = (tab: ReadonlyMap<string, readonly unknown[]>) => {
  unsentTab = tab;
};
