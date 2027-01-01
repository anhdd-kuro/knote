"use client";
// A conversation's messages in the open view (#951): the latest page, or the
// messages around a linked one, older pages while scrolling up and newer ones
// while scrolling down (by message number), what is new or changed after the
// live signal names the conversation, and messages written here shown at once
// (pending) until the server's copy replaces them.
import { useCallback, useRef, useState } from "react";
import { useWindowListener } from "@/modules/ui/ui/browser-effects";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLiveRef } from "@/modules/ui/ui/use-live-ref";
import { api, isTransient } from "@/modules/ui/ui/ui";
import { CHAT_CHANGED_EVENT } from "@/modules/ui/ui/use-workspace-signals";
import { firstStoredSeq, lastStoredSeq, mergeMessages, withChanges, withLatest, withNewer, withOlder, withWritten, unreadLine, type ChatMessage } from "@/modules/chat/chat-client";
import type { ChannelSummary } from "@/modules/chat/chat";
import type { ChatRefs } from "./chat-text";

type Page = { channel: ChannelSummary; messages: ChatMessage[]; refs: ChatRefs; hasOlder?: boolean; hasNewer?: boolean; pinned?: string[] };
export type Conversation = {
  channel: ChannelSummary | null;
  messages: ChatMessage[];
  refs: ChatRefs;
  hasOlder: boolean;
  hasNewer: boolean;
  // How many requests for older messages are answered, in vain too: what
  // waits for them can tell their drawing from another one.
  olderAnswers: number;
  error: unknown;
  loaded: boolean;
  pinned: string[];
};
const mergeRefs = (a: ChatRefs, b: ChatRefs): ChatRefs => ({ users: { ...a.users, ...b.users }, pages: { ...a.pages, ...b.pages } });
const EMPTY: Conversation = { channel: null, messages: [], refs: { users: {}, pages: {} }, hasOlder: false, hasNewer: false, olderAnswers: 0, error: null, loaded: false, pinned: [] };

async function fetchPage(channelId: string, params: Record<string, string>, signal?: AbortSignal) {
  const page = await api<Page>(`/api/chat/messages?${new URLSearchParams({ channel: channelId, ...params })}`, undefined, {}, signal);
  if (page?.channel?.id !== channelId || !Array.isArray(page.messages) || !page.refs) throw new Error("Invalid chat page");
  return page;
}

function unsent(message: ChatMessage) {
  return message.pending || message.failed;
}

function refreshFailed(cause: unknown) {
  if (cause instanceof Error && cause.name === "AbortError") return;
  if (!isTransient(cause)) console.warn("Chat refresh failed");
}

function useChatChanges(channelId: string | null, refresh: () => Promise<void>) {
  useWindowListener(CHAT_CHANGED_EVENT, (event) => {
    const ids: string[] | null = event instanceof CustomEvent ? event.detail : null;
    if (!ids || (channelId && ids.includes(channelId))) refresh().catch(refreshFailed);
  });
}

// The latest page, and with more unread than it holds the ones before it: the
// conversation opens at the first unread message. Up to FIRST_PAGES more
// requests; further back they come while scrolling up.
const FIRST_PAGES = 2;
async function fetchLatest(channelId: string, me: string, signal: AbortSignal): Promise<Page> {
  let page = await fetchPage(channelId, { limit: "50" }, signal);
  for (let i = 0; i < FIRST_PAGES && page.hasOlder && unreadLine(page.messages, page.channel.unread, me).left; i++) {
    const first = firstStoredSeq(page.messages);
    // Without an answer: what is there is shown, the rest comes while scrolling.
    const older = first === null ? null : await fetchPage(channelId, { before: String(first), limit: "100" }, signal).catch((error) => { refreshFailed(error); return null; });
    if (!older) break;
    page = { ...page, messages: [...older.messages, ...page.messages], refs: mergeRefs(older.refs, page.refs), hasOlder: older.hasOlder };
  }
  return page;
}

export function useConversation(channelId: string, around: number | null, me: string, onWorkspace?: (workspaceId: string) => void) {
  const [state, setState] = useState(() => ({ ...EMPTY, channelId, around }));
  if (state.channelId !== channelId || state.around !== around) {
    const messages = state.channelId === channelId ? state.messages.filter(unsent) : [];
    setState({ ...EMPTY, channelId, around, messages });
  }
  const currentRef = useLiveRef(state);
  const latest = useRef(0);
  const lifetime = useRef<AbortSignal | null>(null);
  const busyNewer = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setState((s) => ({ ...EMPTY, channelId: s.channelId, around: s.around, messages: s.messages.filter(unsent) }));
    setAttempt((n) => n + 1);
  }, []);
  const pendingRefresh = useRef(false);
  const busyOlder = useRef<AbortSignal | null>(null);
  const catchUp = useCallback(async () => {
    const signal = lifetime.current;
    const before = currentRef.current;
    if (!signal || signal.aborted || before?.channelId !== channelId) return;
    if (!before.loaded) {
      pendingRefresh.current = true;
      return;
    }
    if (before.error) return;
    const request = ++latest.current;
    const loaded = before.messages.filter((m) => !unsent(m)).length;
    const until = before.hasNewer ? lastStoredSeq(before.messages) : null;
    const page = await fetchPage(channelId, { limit: String(Math.min(100, Math.max(50, loaded))), ...(until !== null && { before: String(until + 1) }) }, signal);
    if (signal.aborted || latest.current !== request) return;
    setState((s) => ({
      ...s,
      ...(until !== null ? withChanges(s, page.messages) : withLatest(s, page)),
      channel: page.channel, refs: mergeRefs(s.refs, page.refs), pinned: page.pinned ?? s.pinned,
    }));
  }, [channelId, currentRef]);
  const firstPage = useCallback(async (signal: AbortSignal) => {
    lifetime.current = signal;
    pendingRefresh.current = false;
    if (around === -1) return null;
    return around !== null ? fetchPage(channelId, { before: String(around + 25), limit: "50" }, signal) : fetchLatest(channelId, me, signal);
  }, [around, channelId, me]);
  useAbortableTask(firstPage, {
    reload: attempt,
    onSuccess(page) {
      if (!page) return;
      if (page.channel.workspaceId) onWorkspace?.(page.channel.workspaceId);
      const last = lastStoredSeq(page.messages);
      const hasNewer = around !== null && last !== null && page.channel.lastSeq > last;
      if (around !== null && !hasNewer) pendingRefresh.current = true;
      setState((s) => ({ ...s, channel: page.channel, messages: mergeMessages(s.messages, page.messages), refs: page.refs,
        hasOlder: !!page.hasOlder, hasNewer, error: null, loaded: true, pinned: page.pinned ?? [] }));
    },
    onError(error) {
      setState((s) => ({ ...s, error, loaded: true }));
    },
  });
  useChatChanges(channelId, catchUp);
  const behind = useRef(false);
  const refreshAfterLoad = useCallback(async () => {
    const needed = state.loaded && (pendingRefresh.current || (behind.current && !state.hasNewer));
    behind.current = state.hasNewer;
    if (!needed) return;
    pendingRefresh.current = false;
    await catchUp();
  }, [state.loaded, state.hasNewer, catchUp]);
  useAbortableTask(refreshAfterLoad, { onError: refreshFailed });
  const loadOlder = useCallback(() => {
    const s = currentRef.current;
    const signal = lifetime.current;
    if (!signal || signal.aborted || !s?.hasOlder || s.channelId !== channelId) return false;
    if (busyOlder.current === signal) return true;
    const first = firstStoredSeq(s.messages);
    if (first === null) return false;
    busyOlder.current = signal;
    fetchPage(channelId, { before: String(first), limit: "50" }, signal)
      .catch((error) => { refreshFailed(error); return null; })
      .then((page) => {
        if (busyOlder.current === signal) busyOlder.current = null;
        if (!signal.aborted) setState((x) => ({ ...x, ...(page && { ...withOlder(x, page, first), refs: mergeRefs(x.refs, page.refs) }), olderAnswers: x.olderAnswers + 1 }));
      }).catch(refreshFailed);
    return true;
  }, [channelId, currentRef]);
  const loadNewer = useCallback(async () => {
    const s = currentRef.current;
    const signal = lifetime.current;
    if (!s || !signal || signal.aborted) return;
    const last = lastStoredSeq(s.messages);
    if (busyNewer.current || !s.hasNewer || last === null) return;
    busyNewer.current = true;
    try {
      const page = await fetchPage(channelId, { after: String(last), limit: "50" }, signal);
      if (signal.aborted) return;
      setState((x) => ({ ...x, ...withNewer(x, page, last), channel: page.channel, refs: mergeRefs(x.refs, page.refs) }));
    } catch {
      // Tried again with the next scroll.
    } finally {
      busyNewer.current = false;
    }
  }, [channelId, currentRef]);
  // From further back to the newest messages at once; false: they could not be loaded.
  const toLatest = useCallback(async () => {
    const page = await fetchPage(channelId, { limit: "50" }).catch((error) => { refreshFailed(error); return null; });
    if (page) setState((s) => ({ ...s, ...withLatest(s, page, true), channel: page.channel, refs: mergeRefs(s.refs, page.refs), pinned: page.pinned ?? s.pinned }));
    return !!page;
  }, [channelId]);

  const put = useCallback((messages: ChatMessage[]) => setState((s) => s.channelId === channelId ? { ...s, ...withWritten(s, messages) } : s), [channelId]);
  const drop = useCallback((id: string) => setState((s) => ({ ...s, messages: s.messages.filter((m) => m.id !== id) })), []);
  const setChannel = useCallback((patch: Partial<ChannelSummary>) => setState((s) => (s.channel?.id === channelId ? { ...s, channel: { ...s.channel, ...patch } } : s)), [channelId]);
  const setPinned = useCallback((pinned: string[]) => setState((s) => s.channelId === channelId ? { ...s, pinned } : s), [channelId]);
  return { ...state, retry, catchUp, loadOlder, loadNewer, toLatest, put, drop, setChannel, setPinned };
}

type Thread = { parent: ChatMessage | null; replies: ChatMessage[]; refs: ChatRefs; error: unknown };
const EMPTY_THREAD: Thread = { parent: null, replies: [], refs: EMPTY.refs, error: null };

export function useThread(channelId: string | null, messageId: string | null) {
  const [state, setState] = useState(() => ({ ...EMPTY_THREAD, scope: { channelId, messageId } }));
  const { scope } = state;
  if (scope.channelId !== channelId || scope.messageId !== messageId) {
    setState({ ...EMPTY_THREAD, scope: { channelId, messageId } });
  }
  const latest = useRef(0);
  const currentRef = useLiveRef(state);
  const load = useCallback(async (signal?: AbortSignal) => {
    const before = currentRef.current;
    if (!scope.messageId || before?.scope !== scope) return;
    const request = ++latest.current;
    try {
      const data = await api<{ parent: ChatMessage; replies: ChatMessage[]; refs: ChatRefs }>(
        `/api/chat/thread?message=${scope.messageId}`, undefined, {}, signal,
      );
      if (signal?.aborted || request !== latest.current || currentRef.current?.scope !== scope) return;
      if (data.parent.id !== scope.messageId || data.parent.channelId !== scope.channelId || !Array.isArray(data.replies) || !data.refs) {
        setState((s) => s.scope === scope ? { ...s, error: new Error("Invalid chat thread") } : s);
        return;
      }
      const previous = new Set(before.replies);
      setState((s) => {
        if (s.scope !== scope) return s;
        const keep = s.replies.filter((reply) => unsent(reply) || !previous.has(reply));
        return { scope, parent: data.parent, replies: mergeMessages(keep, data.replies), refs: data.refs, error: null };
      });
    } catch (error) {
      if (!signal?.aborted && request === latest.current && currentRef.current?.scope === scope) setState((s) => s.scope === scope ? { ...s, error } : s);
    }
  }, [scope, currentRef]);
  useAbortableTask(load, { onError: refreshFailed });
  useChatChanges(channelId, load);
  const put = useCallback((replies: ChatMessage[]) => setState((s) => s.scope === scope ? { ...s, replies: mergeMessages(s.replies, replies) } : s), [scope]);
  const drop = useCallback((id: string) => setState((s) => ({ ...s, replies: s.replies.filter((r) => r.id !== id) })), []);
  return { ...state, reload: load, put, drop };
}
