"use client";
// An open conversation (#951): its header (name, topic, notification
// level, settings), the messages – older ones load while scrolling up, the
// "Neu" line above the first unread one, read marks while the newest is in
// view –, the composer and a thread beside it (over it on phones). A
// message's link (#chat/<conversation>/<message>) scrolls to it, or opens
// its thread when it is a reply. In end-to-end encrypted spaces the
// messages are encrypted and decrypted here with the space key.
import { displayDateTime, displayWeekdayDate } from "@/modules/shared/display-date";
import { LOCALE_TAG } from "@/modules/i18n/locale-tag";
import { Fragment, useCallback, useId, useRef, useState, useMemo } from "react";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { useLayoutSync, useSubscription } from "@/modules/ui/ui/effects";
import { loadView } from "@/modules/ui/ui/load-view";
import * as Dropdown from "@/modules/ui/ui/dropdown-menu";
import { copyOrShow } from "@/modules/ui/ui/copy-refused";
import { MenuContent } from "@/modules/ui/ui/menu-sheet";
import dynamic from "@/modules/ui/ui/lazy-view";
import { ArrowDown, ArrowLeft, Bell, BellSlash, BellSimpleRinging, GearSix, Hash, Lock, PushPin, UsersThree, X } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { classifyError } from "@/modules/shared/error-kinds";
import { redactSecrets } from "@/modules/platform/redact";
import { ApiError, PageIcon, api, deviceOffline, isTransient, reportError, showNotice } from "@/modules/ui/ui/ui";
import { LoadFailed, LoadState } from "@/modules/ui/ui/load-state";
import { focusSoon, useLiveWhen } from "@/modules/ui/ui/focus-after";
import { useBackLayer } from "@/modules/ui/ui/use-back-layer";
import { showToast, showUndo } from "@/modules/ui/ui/toast";
import { confirmDanger } from "@/modules/ui/ui/confirm-dialog";
import { useE2ee, decryptChats, decryptedChat, encryptChat, openedSpace, openSpace } from "@/modules/auth/ui/e2ee-store";
import { ChatMessageItem, type MessageActions } from "./chat-message";
import { ChatComposer } from "./chat-composer";
import { useMessageKeys } from "./message-keys";
import { useConversation, useThread } from "./use-conversation";
import { useChatWords } from "./chat-names";
import { loadChatList, patchConversation, useChatList } from "./chat-store";
import { useLoad } from "@/modules/ui/ui/use-load";
import { ThreadMessages } from "./thread-messages";
import { TypingLine, useTypers, useTypingSender } from "./typing";
import type { ChatContext } from "@/modules/chat/ui/chat-context";
import { PENDING_SEQ, chatHash, conversationTitle, dayKey, mentionsOf, readMark, runsOn, type ChatMessage, countSince, lastStoredSeq, scrollToMessage, unreadLine, unreadLineOlder, type UnreadLine } from "@/modules/chat/chat-client";
import type { NotifyLevel } from "@/modules/chat/chat-access";
import { chatDraftKey, forgetConversationDrafts } from "@/modules/chat/chat-drafts";
import { dropUnsent, inOrder, keepUnsent, onUnsentChange, unsentOf } from "@/modules/chat/chat-outbox";
import type { PersonPresence } from "@/modules/chat/chat-presence";
import type { MediaPick } from "@/modules/files/ui/media-picker";
import { CallAnnounce, CallBanner, CallStartButton, startConversationCall, useConversationCall, VoiceRoomBar } from "./chat-call";
import { PresenceDot, usePresence, usePresenceWords } from "./presence";
import { uploadToChat } from "./chat-upload";
import { cn } from "@/modules/ui/cn";

// The day and "new" separators: a label between two lines.
const SEPARATOR = "mx-4 mt-3 mb-1 flex items-center gap-2 text-xs before:flex-1 before:border-t after:flex-1 after:border-t";
const CONVERSATION = "flex h-full min-h-0 flex-1";
const CHAT_HEADER = "chat-header relative flex min-h-13 items-center gap-2 border-b border-b-border px-4 py-2.5 pointer-coarse:gap-1 pointer-coarse:py-1 pointer-coarse:[&>:is(.icon-button,.chat-bookmark)]:min-w-11 pointer-coarse:[&>:is(.icon-button,.chat-bookmark)]:min-h-11 pointer-coarse:[&>:is(.icon-button,.chat-bookmark)]:shrink-0 pointer-coarse:[&>:is(.icon-button,.chat-bookmark)]:justify-center landscape:[@media(max-height:31.25rem)]:[html.keyboard-docked_.app-shell.keyboard-open_&]:hidden";
const MESSAGES = "chat-messages min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2 pb-3";
const LOADING = "muted px-5 py-4";
const READONLY = "border-t border-t-border px-5 py-3 text-sm";
import { safeCollisionPadding } from "@/modules/ui/ui/safe-area";
import { usingKeyboard } from "@/modules/ui/ui/input-modality";

const ChannelSettingsDialog = dynamic(() => loadView(() => import("./channel-settings").then((m) => ({ default: m.ChannelSettingsDialog }))), { ssr: false });
const MessageToDialog = dynamic(() => loadView(() => import("./chat-dialogs").then((m) => ({ default: m.MessageToDialog }))), { ssr: false });
const RemindDialog = dynamic(() => loadView(() => import("./chat-dialogs").then((m) => ({ default: m.RemindDialog }))), { ssr: false });
const E2eeUnlockDialog = dynamic(() => loadView(() => import("@/modules/auth/ui/e2ee").then((m) => ({ default: m.E2eeUnlockDialog }))), { ssr: false });
const nearEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < 48;
// How far below the list's top edge a message ends.
const endOf = (box: HTMLElement, el: Element) => el.getBoundingClientRect().bottom - box.getBoundingClientRect().top;
// What one reads: the first message in view, and where it ends.
function reading(box: HTMLElement) {
  const el = [...box.querySelectorAll("[data-chat-message]")].find((message) => endOf(box, message) > 0);
  return el ? { id: el.getAttribute("data-chat-message"), end: endOf(box, el) } : null;
}

class ChatLockedError extends Error {}
// One's own message to be sent later (GET /api/chat/scheduled).
type Scheduled = { id: string; text: string | null; cipher: string | null; threadId: string | null; alsoChannel: boolean; mentions?: string[]; mentionsChannel?: boolean; attachments: string[]; sendAt: number };

function reportChatFailure(cause: unknown) {
  if (cause instanceof Error && cause.name === "AbortError") return;
  const { kind, detail } = classifyError(cause instanceof Error ? cause : null);
  const refusal = cause instanceof ApiError && !cause.transient && cause.status >= 400 && cause.status < 500;
  if ((refusal || cause instanceof ChatLockedError) && detail && redactSecrets(detail) === detail) reportError({ kind, detail });
  else reportError({ kind });
}

function chatRefreshFailed(cause: unknown) {
  if (cause instanceof Error && cause.name === "AbortError") return;
  if (!deviceOffline() && !isTransient(cause)) console.warn("Chat refresh failed");
}

type ConversationProps = { ctx: ChatContext; channelId: string; messageId: string | null; pane: boolean; onBack: (() => void) | null };
type Target = { seq: number | null; thread: string | null; id: string | null };
const NO_TARGET: Target = { seq: null, thread: null, id: null };

export function ChatConversation(props: ConversationProps) {
  return <OpenConversation key={`${props.ctx.me.id}:${props.ctx.workspaceId}:${props.channelId}`} {...props} />;
}

// The list under the pin: the messages themselves, also from further back
// than what the conversation has loaded (`shown`: those follow an edit).
function PinnedMessages({ channelId, pinned, shown, spaceId }: { channelId: string; pinned: string[]; shown: ChatMessage[]; spaceId: string | null }) {
  const t = useT();
  const { data, error, reload } = useLoad(async () => (await api<{ messages: ChatMessage[] }>(`/api/chat/pins?channel=${channelId}`)).messages, { key: `${channelId}:${pinned.join()}` });
  const messages = useMemo(() => data?.map((m) => shown.find((now) => now.id === m.id) ?? m), [data, shown]);
  useE2ee();
  const decrypt = useCallback(async () => {
    if (spaceId && messages) await decryptChats(spaceId, channelId, messages);
  }, [spaceId, channelId, messages]);
  useAbortableTask(decrypt, { onError: chatRefreshFailed });
  return (
    <div className="flex max-h-44 shrink-0 flex-col gap-1 overflow-y-auto border-b border-border px-3 py-1.5" role="group" aria-label={t("Angeheftete Nachrichten", "Pinned messages")}>
      {messages ? (
        messages
          .filter((m) => pinned.includes(m.id))
          .map((m) => (
            <a key={m.id} href={`#${chatHash(channelId, m.id)}`} className="flex items-center gap-1.5 text-md text-secondary-text no-underline hover:text-foreground [&>span]:truncate [&>strong]:shrink-0">
              <PushPin size={12} aria-hidden="true" /> <strong>{m.author?.name}</strong> <span>{((m.cipher ? decryptedChat(m.id, m.cipher) : m.text) ?? "").slice(0, 120)}</span>
            </a>
          ))
      ) : (
        <LoadState error={error} onRetry={reload} size="sm">
          <p className="muted">{t("Wird geladen …", "Loading …")}</p>
        </LoadState>
      )}
    </div>
  );
}

function OpenConversation({ ctx, channelId, messageId, pane, onBack }: ConversationProps) {
  const t = useT();
  const me = ctx.me.id;
  const [thread, setThread] = useState<string | null>(null);
  const [link, setLink] = useState<{ messageId: string | null; target: Target | null }>({ messageId, target: null });
  if (link.messageId !== messageId) setLink({ messageId, target: null });
  const locate = useCallback(async (signal: AbortSignal) => {
    if (!messageId) return null;
    const data = await api<{ parent: ChatMessage; replies: ChatMessage[] }>(`/api/chat/thread?message=${messageId}`, undefined, {}, signal);
    if (data.parent.channelId !== channelId) return NO_TARGET;
    const reply = data.parent.id !== messageId;
    return { seq: data.parent.seq, thread: reply || data.replies.length ? data.parent.id : null, id: messageId };
  }, [messageId, channelId]);
  useAbortableTask(locate, {
    onSuccess(target) {
      if (!target) return;
      setLink({ messageId, target });
      if (target.thread && target.thread !== messageId) setThread(target.thread);
    },
    onError() {
      setLink({ messageId, target: NO_TARGET });
    },
  });
  const target = link.target ?? NO_TARGET;
  const conv = useConversation(channelId, messageId && !link.target ? -1 : target.seq, me, (home) => {
    if (!pane && home !== ctx.workspaceId) ctx.onOtherWorkspace?.(home);
  });
  const { list: chatList } = useChatList(ctx.workspaceId, me);
  const channel = conv.channel ?? chatList?.channels.find((item) => item.id === channelId) ?? chatList?.direct.find((item) => item.id === channelId) ?? null;
  const wordChannels = useMemo(() => (channel ? [channel] : []), [channel]);
  const words = useChatWords(wordChannels);
  const root = useRef<HTMLDivElement>(null);
  // In the thread first, where a message can stand a second time.
  const messageEl = (id: string) => [...(root.current?.querySelectorAll<HTMLElement>(`[data-chat-message="${CSS.escape(id)}"]`) ?? [])].at(-1);
  const closeThread = () => {
    setThread(null);
    if (thread) focusSoon(() => (root.current?.querySelector(".chat-thread") ? null : messageEl(thread)));
  };
  useBackLayer(!!thread, closeThread);
  const [settings, setSettings] = useState(false);
  const [makeOf, setMakeOf] = useState<{ m: ChatMessage; kind: "task" | "page" } | null>(null);
  const [remind, setRemind] = useState<ChatMessage | null>(null);
  const [unlock, setUnlock] = useState(false);
  const [showPins, setShowPins] = useState(false);

  // Encryption: the space's key, and the messages decrypted with it.
  const e2ee = useE2ee();
  const encrypted = !!channel?.encrypted;
  // What is typed stays on this device, but never in an encrypted
  // conversation: only once the server said just now that it is none.
  const keepsDrafts = conv.channel?.encrypted === false;
  const forgetDrafts = useCallback(async () => {
    if (encrypted) forgetConversationDrafts(me, channelId);
  }, [encrypted, me, channelId]);
  useAbortableTask(forgetDrafts, { onError: chatRefreshFailed });
  const spaceId = channel?.spaceId ?? null;
  const keyOpen = encrypted && e2ee.unlocked && !!spaceId && !!openedSpace(spaceId);
  const decrypt = useCallback(async (signal: AbortSignal) => {
    if (!encrypted || !spaceId || !e2ee.unlocked) return;
    const open = openedSpace(spaceId) ?? await openSpace(spaceId);
    if (open && !signal.aborted) await decryptChats(spaceId, channelId, conv.messages);
  }, [encrypted, spaceId, e2ee.unlocked, channelId, conv.messages]);
  useAbortableTask(decrypt, { reload: e2ee.revision, onError: chatRefreshFailed });
  const textOf = (m: ChatMessage): string | null => (m.cipher ? (decryptedChat(m.id, m.cipher) ?? null) : m.text);

  // People and pages the texts may name.
  const people = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of ctx.members) map.set(p.id, p.name);
    for (const p of channel?.members ?? []) map.set(p.id, p.name);
    return map;
  }, [ctx.members, channel?.members]);
  const pageMap = new Map(ctx.pages.map((p) => [p.id, { title: p.title }]));
  const mentionable = (channel?.kind === "direct" || channel?.private ? (channel.members ?? []) : ctx.members.filter((p) => !p.guest)).filter((p) => p.id !== me);
  // Who is online, away or in a call (#951, modules/chat/ui/presence.tsx).
  const presence = usePresence(ctx.workspaceId, { viewer: me });
  const presenceWords = usePresenceWords();
  const partner = channel?.kind === "direct" ? (channel.members ?? []).filter((p) => p.id !== me) : [];
  // The conversation's call (#952, modules/chat/ui/chat-call.tsx).
  const call = useConversationCall(channel ? channel.kind : null, channelId);
  const [announce, setAnnounce] = useState(false);
  const announceId = useId();
  const closeAnnounce = () => setAnnounce(false);

  // The "Neu" line: fixed when the conversation opens (at a linked message
  // further back, once the newest ones are there to count from). With more
  // unread than are loaded it moves up as the older ones come.
  const [newLine, setNewLine] = useState<UnreadLine | undefined>(undefined);
  const line = newLine
    ? unreadLineOlder(newLine, conv.messages, me)
    : conv.loaded && !conv.hasNewer && conv.channel ? unreadLine(conv.messages, conv.channel.unread, me) : undefined;
  if (line !== newLine) setNewLine(line);
  const newSince = line?.at;

  // Scrolling: to the target or the "Neu" line first, else to the end; the
  // end stays in view while one is there; older pages keep the place. The
  // end is the newest message, not the last one loaded so far.
  const list = useRef<HTMLDivElement>(null);
  const keys = useMessageKeys();
  const listKeys = keys.ref;
  const listRef = useCallback(
    (el: HTMLDivElement | null) => {
      list.current = el;
      const end = listKeys(el);
      return () => {
        list.current = null;
        end?.();
      };
    },
    [listKeys],
  );
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // The newest message when the end was left (null: one is there), so the
  // button back can say how many came since.
  const [left, setLeft] = useState<number | null>(null);
  const setAtEnd = (now: boolean) => {
    atEnd.current = now;
    // Further back, the newer ones still to load are not new.
    setLeft((seq) => (now ? null : (seq ?? (conv.hasNewer && conv.channel ? conv.channel.lastSeq : lastStoredSeq(conv.messages)) ?? 0)));
  };
  const lastTop = useRef(0);
  const anchor = useRef<{ answers: number; at: ReturnType<typeof reading> } | null>(null);
  // Newer messages were still to load; something was written meanwhile.
  const behind = useRef(false);
  const toEnd = useRef(false);
  const placed = useRef<string | null>(null);
  useLayoutSync(() => {
    const box = list.current;
    if (!box) return;
    if (!conv.loaded) {
      // Another part follows (a link, or the conversation without one): placed anew.
      setAtEnd(true);
      behind.current = toEnd.current = false;
      placed.current = anchor.current = null;
      return;
    }
    if (behind.current && !conv.hasNewer) {
      setAtEnd(toEnd.current || nearEnd(box));
      toEnd.current = false;
    }
    behind.current = conv.hasNewer;
    if (anchor.current) {
      // Newer messages came before the older ones: the place is still to keep.
      if (conv.olderAnswers === anchor.current.answers) return;
      // By the message, not by the list's height: newer ones can come along,
      // and a browser may have kept the place already.
      const { at } = anchor.current;
      const el = at && box.querySelector(`[data-chat-message="${at.id}"]`);
      if (el) box.scrollTop += endOf(box, el) - at.end;
      anchor.current = null;
      return;
    }
    const key = `${channelId}:${target.id ?? ""}`;
    if (placed.current !== key && (newSince !== undefined || conv.hasNewer)) {
      placed.current = key;
      // A linked reply further back: its thread's message.
      const goal = target.id && (!target.thread || target.thread === target.id) ? target.id : conv.hasNewer ? target.thread : newSince;
      const el = goal ? box.querySelector<HTMLElement>(`[data-chat-message="${goal}"]`) : null;
      if (el) {
        const line = goal === newSince ? box.querySelector("[data-chat-unread]") : null;
        box.scrollTop += scrollToMessage(box.getBoundingClientRect(), el.getBoundingClientRect(), line?.getBoundingClientRect() ?? null, goal === target.id || goal !== newSince);
        if (goal === target.id) {
          el.focus({ preventScroll: true });
        }
      } else box.scrollTop = box.scrollHeight;
      // Known at once, not only with the scroll event: the observer below
      // would take a message in the middle for the end.
      setAtEnd(!conv.hasNewer && nearEnd(box));
      lastTop.current = box.scrollTop;
      return;
    }
    if (atEnd.current) box.scrollTop = box.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setAtEnd is new on every render and reads only what is listed here
  }, [conv.messages, conv.loaded, conv.hasNewer, conv.olderAnswers, channelId, target, newSince]);
  // Pictures and link previews get their height only once they are there,
  // the box a smaller one with the keyboard: the end stays in view then too.
  const count = conv.messages.length;
  useSubscription(() => {
    const box = list.current;
    if (!box || !conv.loaded || !count || typeof ResizeObserver === "undefined") return () => {};
    const observer = new ResizeObserver(() => {
      if (!atEnd.current || anchor.current) return;
      box.scrollTop = box.scrollHeight;
      // A higher box (the phone's bottom bar goes as the keyboard comes) moves
      // the list up by itself: the event of that is nobody scrolling up.
      lastTop.current = box.scrollTop;
    });
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    return () => observer.disconnect();
  }, [conv.loaded, count]);
  // Older pages while the top is near.
  const { loaded, loadOlder, hasOlder, olderAnswers, loadNewer, hasNewer } = conv;
  const [requestedAt, setRequestedAt] = useState<number | null>(null);
  const olderComing = loaded && requestedAt === olderAnswers;
  const live = useLiveWhen(conv.loaded && !olderComing);
  useSubscription(() => {
    const el = top.current,
      box = list.current;
    if (!el || !box || !loaded || !hasOlder || typeof IntersectionObserver === "undefined") return () => {};
    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting || !loadOlder()) return;
        anchor.current = { answers: olderAnswers, at: reading(box) };
        setRequestedAt(olderAnswers);
      },
      { root: box, rootMargin: "300px 0px 0px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasOlder, loadOlder, loaded, olderAnswers]);
  // Newer ones while the end of a part further back is near; looked at again
  // with every page, the end can still be in view then.
  useSubscription(() => {
    const el = bottom.current,
      box = list.current;
    if (!el || !box || !hasNewer || !count || typeof IntersectionObserver === "undefined") return () => {};
    const io = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) loadNewer().catch(chatRefreshFailed); }, { root: box, rootMargin: "0px 0px 300px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNewer, loadNewer, count]);

  const arrived = left === null ? 0 : countSince(conv.messages, left, me);
  // From a part further back to the newest messages (the layout effect above
  // scrolls once they are there); false: they could not be loaded.
  const fromFurtherBack = async () => {
    toEnd.current = true;
    const there = await conv.toLatest();
    if (!there) toEnd.current = false;
    return there;
  };
  // The button goes: on to the message it led to (a finger would only bring
  // up that message's tools).
  const focusLatest = () => {
    if (usingKeyboard()) [...(list.current?.querySelectorAll<HTMLElement>("[data-chat-message]") ?? [])].at(-1)?.focus({ preventScroll: true });
  };
  const toLatest = async () => {
    const box = list.current;
    if (!box) return;
    if (conv.hasNewer) {
      if (await fromFurtherBack()) requestAnimationFrame(focusLatest);
      return;
    }
    setAtEnd(true);
    box.scrollTop = box.scrollHeight;
    focusLatest();
  };

  // Read marks: the newest message while the end is in view and the tab shown.
  const readSent = useRef(0);
  const markRead = useCallback(() => {
    if (!atEnd.current || conv.hasNewer || document.visibilityState !== "visible") return;
    const seq = readMark(conv.messages, readSent.current);
    if (seq === null || (conv.channel && conv.channel.unread === 0 && readSent.current > 0)) return;
    readSent.current = seq;
    patchConversation(ctx.workspaceId, channelId, { unread: 0, mentions: 0 });
    api("/api/command", { action: "chat.read", channelId, seq }).catch((cause) => {
      if (readSent.current === seq) readSent.current = 0;
      chatRefreshFailed(cause);
    });
  }, [conv.messages, conv.hasNewer, conv.channel, ctx.workspaceId, channelId]);
  useSubscription(() => {
    const timer = window.setTimeout(markRead, 600);
    const shown = () => markRead();
    document.addEventListener("visibilitychange", shown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [markRead]);

  // ---- Writing ----

  const mayPost = !!channel?.mayPost;
  const contentOf = async (messageId: string, text: string) => {
    if (!encrypted) return { text };
    if (!spaceId || !keyOpen) throw new ChatLockedError(t("Entsperre den Bereich, um zu schreiben.", "Unlock the space to write."));
    const mentions = mentionsOf(text);
    return { cipher: await encryptChat(spaceId, channelId, messageId, text), mentions: mentions.people, mentionsChannel: mentions.channel };
  };
  const send = async (text: string, files: MediaPick[], threadId: string | null = null, alsoChannel = false, existing?: ChatMessage, sendAt?: number) => {
    const id = existing?.id ?? crypto.randomUUID();
    if (sendAt) {
      try {
        await api("/api/command", { action: "chat.schedule", channelId, messageId: id, ...(await contentOf(id, text)), ...(!!threadId && { threadId, alsoChannel }), attachments: files.map((f) => f.id), sendAt });
        loadScheduled();
        showToast({ text: t(`Wird am ${displayDateTime(new Date(sendAt))} gesendet.`, `Will be sent on ${displayDateTime(new Date(sendAt))}.`) });
        return true;
      } catch (e) {
        reportChatFailure(e);
        return false;
      }
    }
    const pending: ChatMessage = existing
      ? { ...existing, failed: false, pending: true }
      : {
          id,
          channelId,
          seq: Math.max(PENDING_SEQ, ...unsentOf(me, channelId, keepsDrafts).map((m) => m.seq)) + 1,
          author: { id: me, name: ctx.me.name },
          text,
          cipher: null,
          threadId,
          alsoChannel,
          replyCount: 0,
          lastReplyAt: null,
          createdAt: Date.now(),
          editedAt: null,
          deleted: false,
          reactions: [],
          attachments: files.map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, url: f.url })),
          links: [],
          mayEdit: false,
          mayDelete: false,
          pending: true,
        };
    const place = (message: ChatMessage) => {
      if (!threadId || alsoChannel) conv.put([message]);
      if (threadId && threadId === thread) threadState.put([message]);
    };
    // Shown from there, also after leaving the conversation (modules/chat/chat-outbox.ts).
    keepUnsent(me, pending, keepsDrafts);
    if (!threadId || alsoChannel) {
      setAtEnd(true);
      // From further back: on to the newest messages, where it stands.
      if (conv.hasNewer) fromFurtherBack().catch(chatRefreshFailed);
    }
    setNewLine({ at: null, left: 0 });
    try {
      const body = await contentOf(id, existing ? (existing.text ?? "") : text);
      const { message } = await inOrder(channelId, () =>
        api<{ message: ChatMessage }>("/api/command", {
          action: "chat.send",
          channelId,
          messageId: id,
          ...body,
          ...(!!threadId && { threadId, alsoChannel }),
          ...(!!pending.attachments.length && { attachments: pending.attachments.map((f) => f.id) }),
        }),
      );
      dropUnsent(me, channelId, [id]);
      place(message);
      return true;
    } catch (e) {
      keepUnsent(me, { ...pending, pending: false, failed: true }, keepsDrafts);
      reportChatFailure(e);
      return true;
    }
  };
  const actions: MessageActions = {
    react: (m, emoji, on) => {
      api<{ reactions: ChatMessage["reactions"] }>("/api/command", { action: "chat.react", messageId: m.id, emoji, on })
        .then(({ reactions }) => {
          conv.put(conv.messages.filter((x) => x.id === m.id).map((x) => ({ ...x, reactions })));
          if (thread) threadState.reload().catch(chatRefreshFailed);
        })
        .catch(reportChatFailure);
    },
    thread: (m) => setThread(m.id),
    edit: async (m, text) => {
      try {
        const { message } = await api<{ message: ChatMessage }>("/api/command", { action: "chat.edit", messageId: m.id, ...(await contentOf(m.id, text)) });
        conv.put(conv.messages.some((x) => x.id === m.id) ? [message] : []);
        if (thread) threadState.put([message]);
        return true;
      } catch (e) {
        reportChatFailure(e);
        return false;
      }
    },
    remove: (m) => {
      confirmDanger(t("Diese Nachricht löschen?", "Delete this message?"), t("Löschen", "Delete")).then(async (ok) => {
        if (!ok) return;
        const el = globalThis.document && messageEl(m.id);
        const from = el && (el.contains(document.activeElement) ? document.activeElement : document.body);
        await api("/api/command", { action: "chat.delete", messageId: m.id });
        await conv.catchUp();
        if (el && from) focusSoon(() => (el.querySelector('[role="toolbar"]') ? null : el), from);
        if (thread) threadState.reload().catch(chatRefreshFailed);
      }).catch(reportChatFailure);
    },
    toTask: (m) => {
      api<{ pageId: string; rowId: string }>("/api/command", { action: "chat.toTask", messageId: m.id })
        .then((made) =>
          showToast({ text: t("Aufgabe erstellt.", "Task created."), action: { label: t("Öffnen", "Open"), run: () => ctx.onOpenPage(made.pageId, made.rowId) } }),
        )
        .catch(() => setMakeOf({ m, kind: "task" }));
    },
    toPage: (m) => {
      if (!channel?.spaceId) return setMakeOf({ m, kind: "page" });
      api<{ pageId: string }>("/api/command", { action: "chat.toPage", messageId: m.id })
        .then((made) => showToast({ text: t("Seite erstellt.", "Page created."), action: { label: t("Öffnen", "Open"), run: () => ctx.onOpenPage(made.pageId, null) } }))
        .catch(() => setMakeOf({ m, kind: "page" }));
    },
    remind: (m) => setRemind(m),
    pin: channel?.mayPost
      ? (m, on) => {
          api<{ pinned: string[] }>("/api/command", { action: "chat.pin", messageId: m.id, on })
            .then((r) => conv.setPinned(r.pinned))
            .catch(reportChatFailure);
        }
      : undefined,
    copyLink: (m) => {
      const link = `${location.origin}${location.pathname}#${chatHash(channelId, m.id)}`;
      copyOrShow(link).then((copied) => copied && showNotice(t("Link kopiert.", "Link copied."))).catch(reportChatFailure);
    },
    retry: (m) => {
      send(m.text ?? "", [], m.threadId, m.alsoChannel, m).catch(reportChatFailure);
    },
    discard: (m) => {
      dropUnsent(me, channelId, [m.id]);
      conv.drop(m.id);
      threadState.drop(m.id);
    },
    openPage: (pageId, rowId) => ctx.onOpenPage(pageId, rowId),
  };
  const threadState = useThread(channelId, thread);
  const threadLive = useLiveWhen(!!threadState.parent);
  // One's own messages not confirmed yet: shown here again after leaving the
  // conversation or reloading, until they went out or were discarded.
  const { put: putMessages, messages: shownMessages } = conv;
  const { put: putReplies, replies: shownReplies, parent: threadParent } = threadState;
  useSubscription(() => {
    const show = () => {
      if (!loaded || !conv.channel) return;
      const waiting = unsentOf(me, channelId, keepsDrafts);
      if (!waiting.length) return;
      const arrived = new Set([...shownMessages, ...shownReplies].filter((m) => m.seq < PENDING_SEQ).map((m) => m.id));
      const done = waiting.filter((m) => arrived.has(m.id));
      if (done.length) dropUnsent(me, channelId, done.map((m) => m.id));
      const differs = (list: readonly ChatMessage[], m: ChatMessage) => {
        const now = list.find((x) => x.id === m.id);
        return !now || !!now.failed !== !!m.failed || !!now.pending !== !!m.pending;
      };
      const open = waiting.filter((m) => !arrived.has(m.id));
      const main = open.filter((m) => (!m.threadId || m.alsoChannel) && differs(shownMessages, m));
      if (main.length) putMessages(main);
      const replies = threadParent ? open.filter((m) => m.threadId === thread && differs(shownReplies, m)) : [];
      if (replies.length) putReplies(replies);
    };
    show();
    return onUnsentChange(show);
  }, [me, channelId, keepsDrafts, loaded, conv.channel, shownMessages, shownReplies, thread, threadParent, putMessages, putReplies]);
  // One's own messages waiting to be sent later.
  const [scheduled, setScheduled] = useState<Scheduled[]>([]);
  const lastSeq = conv.channel?.lastSeq;
  const [scheduleRequest, setScheduleRequest] = useState({ lastSeq, revision: 0 });
  if (scheduleRequest.lastSeq !== lastSeq) setScheduleRequest({ lastSeq, revision: scheduleRequest.revision + 1 });
  const loadScheduled = () => setScheduleRequest((r) => ({ ...r, revision: r.revision + 1 }));
  const requestScheduled = useCallback((signal: AbortSignal) =>
    api<{ scheduled: typeof scheduled }>(`/api/chat/scheduled?channel=${channelId}`, undefined, {}, signal), [channelId]);
  useAbortableTask(requestScheduled, {
    reload: scheduleRequest.revision,
    onSuccess: (result) => setScheduled(result.scheduled),
    onError: chatRefreshFailed,
  });

  const dontSend = async (s: Scheduled) => {
    try {
      await api("/api/command", { action: "chat.schedule.cancel", id: s.id });
      showUndo(t("Nachricht wird nicht gesendet.", "Message will not be sent."), () =>
        api("/api/command", {
          action: "chat.schedule",
          channelId,
          messageId: s.id,
          ...(s.cipher ? { cipher: s.cipher, mentions: s.mentions, mentionsChannel: s.mentionsChannel } : { text: s.text ?? "" }),
          ...(s.threadId && { threadId: s.threadId, alsoChannel: s.alsoChannel }),
          attachments: s.attachments,
          // Due while the offer stood: a moment from now, the server takes nothing sooner.
          sendAt: Math.max(s.sendAt, Date.now() + 45_000),
        }).then(loadScheduled, reportError),
      );
    } catch (e) {
      reportError(e);
    }
    loadScheduled();
  };

  const setLevel = (level: NotifyLevel | null) => {
    api<{ notify: NotifyLevel; own: boolean }>("/api/command", { action: "chat.notify", channelId, level })
      .then((r) => {
        conv.setChannel({ notify: r.notify, notifyOwn: r.own });
        patchConversation(ctx.workspaceId, channelId, { notify: r.notify, notifyOwn: r.own });
      })
      .catch(reportChatFailure);
  };

  // Muted for a while (the channel's settings): shown at the bell, over when
  // its time is – nothing comes from the server then.
  const { setChannel } = conv;
  const mutedUntil = channel?.mutedUntil ?? null;
  const unmuted = useCallback(() => {
    setChannel({ mutedUntil: null });
    patchConversation(ctx.workspaceId, channelId, { mutedUntil: null });
  }, [setChannel, ctx.workspaceId, channelId]);
  useSubscription(() => {
    if (mutedUntil === null) return () => {};
    const timer = window.setTimeout(unmuted, Math.max(0, mutedUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [mutedUntil, unmuted]);
  const unmute = () => { api("/api/command", { action: "chat.notify", channelId, mutedUntil: null }).then(unmuted).catch(reportChatFailure); };

  const title = channel ? conversationTitle(channel, me, words) : "";
  const placeholder = channel
    ? channel.kind === "direct"
      ? t(`Nachricht an ${title}`, `Message ${title}`)
      : t(`Nachricht an #${title}`, `Message #${title}`)
    : "";
  const composerPages = ctx.pages;
  // "… schreibt" (modules/chat/ui/typing.tsx): one's own only while one may
  // post and shows it ("Anzeigen, wenn ich schreibe"); the others' here and
  // in the open thread.
  const showTyping = chatList?.showTyping !== false;
  const typingOn = mayPost && showTyping && (!encrypted || keyOpen);
  const sayTyping = useTypingSender(channelId, null, typingOn);
  const sayThreadTyping = useTypingSender(channelId, thread, typingOn && !!thread);
  const typers = useTypers(channelId, null, me);
  const threadTypers = useTypers(channelId, thread, me);
  const levelLabel = {
    all: t("Alle Nachrichten", "All messages"),
    mentions: t("Nur Erwähnungen", "Mentions only"),
    muted: t("Stumm", "Muted"),
  } satisfies Record<NotifyLevel, string>;

  const paused = mutedUntil !== null && channel?.notify !== "muted";
  const pausedText = paused ? displayDateTime(new Date(mutedUntil)) : "";
  const bellText = paused ? t(`Stumm bis ${pausedText}`, `Muted until ${pausedText}`) : channel ? levelLabel[channel.notify] : "";

  const renderList = (messages: ChatMessage[], inThread: boolean) => {
    let lastDay = "";
    return messages.map((m, i) => {
      const day = dayKey(m.createdAt);
      const dayBreak = day !== lastDay;
      lastDay = day;
      return (
        <Fragment key={m.id}>
          {dayBreak && (
            <div className={cn(SEPARATOR, "text-muted-foreground before:border-t-border after:border-t-border")} role="separator">
              <span>{displayWeekdayDate(m.createdAt, LOCALE_TAG, "long")}</span>
            </div>
          )}
          {!inThread && newSince === m.id && (
            <div className={cn(SEPARATOR, "font-semibold text-danger before:border-danger-border after:border-danger-border")} role="separator" data-chat-unread="" aria-label={t("Neue Nachrichten", "New messages")}>
              <span>{t("Neu", "New")}</span>
            </div>
          )}
          <ChatMessageItem
            m={m}
            text={textOf(m)}
            refs={inThread ? threadState.refs : conv.refs}
            me={me}
            people={people}
            pages={pageMap}
            composerPages={composerPages}
            runOn={!dayBreak && runsOn(messages[i - 1], m) && newSince !== m.id}
            highlight={target.id === m.id}
            mayPost={mayPost}
            encrypted={encrypted}
            pinned={conv.pinned.includes(m.id)}
            actions={inThread ? { ...actions, thread: undefined } : actions}
          />
        </Fragment>
      );
    });
  };

  if (conv.error)
    return (
      <div className={cn(CONVERSATION, "flex-col items-center justify-center gap-3 px-4 py-10")}>
        <LoadFailed error={conv.error} onRetry={conv.retry}>
          {onBack && (
            <button type="button" className="button" onClick={onBack}>
              {t("Zu allen Unterhaltungen", "To all conversations")}
            </button>
          )}
        </LoadFailed>
      </div>
    );
  // Read receipts of a direct conversation: who read one's own last message.
  const lastStored = [...conv.messages].reverse().find((m) => !m.pending && !m.deleted);
  const seenBy =
    channel?.kind === "direct" && lastStored?.author?.id === me && channel.receipts
      ? channel.receipts.filter((r) => r.seq >= lastStored.seq).map((r) => people.get(r.userId) ?? "")
      : [];
  return (
    <div ref={root} className={CONVERSATION} data-chat-channel={channelId}>
      <section className={cn("chat-main flex min-h-0 min-w-0 flex-1 flex-col", thread && "chat-narrow:hidden")} aria-label={title}>
        <header className={CHAT_HEADER}>
          {onBack && (
            <button type="button" className="icon-button hidden chat-narrow:inline-flex" aria-label={t("Zu allen Unterhaltungen", "To all conversations")} onClick={onBack}>
              <ArrowLeft size={18} />
            </button>
          )}
          <span className="inline-flex text-muted-foreground" aria-hidden="true">
            {channel?.kind === "direct" ? <UsersThree size={18} /> : channel?.icon ? <span className="text-[1.125rem] leading-none">{channel.icon}</span> : channel?.private ? <Lock size={18} /> : <Hash size={18} />}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="m-0 truncate text-base">
              {partner.length === 1 && <PresenceDot presence={presence[partner[0].id]} className="me-1.5" />}
              {title || "…"}
            </h1>
            {channel?.topic && <p className="m-0 truncate text-sm text-muted-foreground">{channel.topic}</p>}
            {partner.length === 1 && presence[partner[0].id] && <p className="m-0 truncate text-sm text-muted-foreground">{presenceWords(presence[partner[0].id])}</p>}
          </div>
          {channel?.linkedPage && (
            // The linked page (schema 185): only sent to who may read it.
            <button
              type="button"
              className="chat-bookmark inline-flex max-w-55 flex-none items-center gap-1.5 rounded-control border border-border [background:var(--bg)] px-2.5 py-1 text-sm-plus text-secondary-text hover:[background:var(--hover)] hover:text-foreground chat-narrow:p-1.5 [&_span]:truncate chat-narrow:[&_span]:hidden"
              title={t("Verknüpfte Seite öffnen", "Open the linked page")}
              onClick={() => ctx.onOpenPage(channel.linkedPage!.id, null)}
            >
              <PageIcon name={ctx.pages.find((p) => p.id === channel.linkedPage!.id)?.icon || channel.linkedPage.icon || (channel.linkedPage.kind === "database" ? "table" : "file")} size={15} />
              <span>{ctx.pages.find((p) => p.id === channel.linkedPage!.id)?.title || channel.linkedPage.title || t("Ohne Titel", "Untitled")}</span>
            </button>
          )}
          {channel?.archived && <span className="chip">{t("Archiviert", "Archived")}</span>}
          {conv.pinned.length > 0 && (
            <button type="button" className="icon-button w-auto gap-0.5 px-1.5 py-0 text-xs" aria-expanded={showPins} aria-label={t(`${conv.pinned.length} angeheftet`, `${conv.pinned.length} pinned`)} title={t("Angeheftete Nachrichten", "Pinned messages")} onClick={() => setShowPins(!showPins)}>
              <PushPin size={17} />
              <span>{conv.pinned.length}</span>
            </button>
          )}
          {channel && !channel.archived && !channel.rules.voice && (channel.mayCall || call.mine) && (
            <CallStartButton
              call={call}
              open={channel.kind === "channel" ? announce : undefined}
              controls={announceId}
              onStart={() => {
                if (channel.kind === "direct") startConversationCall(ctx, "direct", channelId, "").catch(reportChatFailure);
                else setAnnounce((a) => !a);
              }}
            />
          )}
          {channel && (
            <Dropdown.Root>
              <Dropdown.Trigger className="icon-button" aria-label={t(`Benachrichtigungen: ${bellText}`, `Notifications: ${bellText}`)} title={bellText}>
                {paused || channel.notify === "muted" ? <BellSlash size={18} /> : channel.notify === "all" ? <BellSimpleRinging size={18} /> : <Bell size={18} />}
              </Dropdown.Trigger>
              <Dropdown.Portal>
                <MenuContent className="dropdown pointer-coarse:[&_.dropdown-item]:min-h-11" data-chat-notify-menu="" align="end" sideOffset={4} collisionPadding={safeCollisionPadding()}>
                  <Dropdown.Label className="menu-label">{t("Benachrichtigen bei", "Notify me about")}</Dropdown.Label>
                  <Dropdown.RadioGroup value={channel.notify} onValueChange={(v) => {
                    if (v === "all" || v === "mentions" || v === "muted") setLevel(v);
                  }}>
                    {(["all", "mentions", "muted"] as const).map((level) => (
                      <Dropdown.RadioItem key={level} value={level} className="dropdown-item">
                        {levelLabel[level]}
                      </Dropdown.RadioItem>
                    ))}
                  </Dropdown.RadioGroup>
                  {(paused || channel.notifyOwn) && <Dropdown.Separator className="dropdown-separator" />}
                  {paused && (
                    <>
                      <Dropdown.Label className="menu-label">{bellText}</Dropdown.Label>
                      <Dropdown.Item className="dropdown-item" onSelect={unmute}>
                        {t("Stummschaltung aufheben", "Unmute")}
                      </Dropdown.Item>
                    </>
                  )}
                  {channel.notifyOwn && (
                    <Dropdown.Item className="dropdown-item" onSelect={() => setLevel(null)}>
                      {t("Auf Standard zurücksetzen", "Reset to default")}
                    </Dropdown.Item>
                  )}
                </MenuContent>
              </Dropdown.Portal>
            </Dropdown.Root>
          )}
          {channel && (
            <button type="button" className="icon-button" aria-label={t("Einstellungen der Unterhaltung", "Conversation settings")} title={t("Einstellungen der Unterhaltung", "Conversation settings")} onClick={() => setSettings(true)}>
              <GearSix size={18} />
            </button>
          )}
          {announce && channel?.kind === "channel" && <CallAnnounce ctx={ctx} id={announceId} channelId={channelId} people={mentionable} onClose={closeAnnounce} />}
        </header>
        {channel && !channel.rules.voice && <CallBanner ctx={ctx} kind={channel.kind} channelId={channelId} call={call} />}
        {/* A voice room (schema 187): its call always open, one click in. */}
        {channel && channel.rules.voice && !channel.archived && <VoiceRoomBar ctx={ctx} channelId={channelId} mayStart={channel.mayCall} call={call} />}
        {showPins && conv.pinned.length > 0 && <PinnedMessages key={channelId} channelId={channelId} pinned={conv.pinned} shown={conv.messages} spaceId={keyOpen ? spaceId : null} />}
        {encrypted && !keyOpen && (
          <div className="flex items-center gap-2 bg-locked-note px-4 py-2 text-sm text-locked-note-fg" role="status">
            <Lock size={14} aria-hidden="true" />
            <span>{t("Die Nachrichten dieses Bereichs sind Ende-zu-Ende verschlüsselt.", "This space's messages are end-to-end encrypted.")}</span>
            <button type="button" className="button compact" onClick={() => setUnlock(true)}>
              {t("Entsperren", "Unlock")}
            </button>
          </div>
        )}
        <div
          className={MESSAGES}
          ref={listRef}
          onKeyDown={keys.onKeyDown}
          role="log"
          aria-live={live}
          aria-relevant="additions"
          aria-label={t("Nachrichten", "Messages")}
          onScroll={(e) => {
            const box = e.currentTarget;
            const near = nearEnd(box);
            // Only scrolling up leaves the end. A picture further up that
            // got its height moves the end away as well, and this event can
            // come before the observer above has followed it.
            if (!near && atEnd.current && box.scrollTop >= lastTop.current) box.scrollTop = box.scrollHeight;
            else if ((near && !conv.hasNewer) !== atEnd.current) setAtEnd(near && !conv.hasNewer);
            lastTop.current = box.scrollTop;
            // Scrolled on while older messages are on their way.
            if (anchor.current) anchor.current.at = reading(box);
            if (atEnd.current) markRead();
          }}
        >
          <div ref={top} className="min-h-px">
            {conv.loaded && !conv.hasOlder && (
              <p className="mx-5 mt-6 mb-3 text-sm text-muted-foreground">
                {channel?.kind === "direct"
                  ? t(`Der Anfang eurer Unterhaltung mit ${title}.`, `The beginning of your conversation with ${title}.`)
                  : t(`Der Anfang von #${title}.`, `The beginning of #${title}.`)}
              </p>
            )}
          </div>
          {!conv.loaded ? (
            <LoadState error={null} onRetry={conv.retry}>
              <p className={LOADING}>{t("Wird geladen …", "Loading …")}</p>
            </LoadState>
          ) : (
            renderList(conv.messages, false)
          )}
          {conv.hasNewer && (
            <div ref={bottom}>
              <p className="chat-loading muted px-5 py-4">{t("Wird geladen …", "Loading …")}</p>
            </div>
          )}
          {!conv.hasNewer && seenBy.length > 0 && (
            <p className="muted mt-0.5 mr-5 mb-0 ml-15.5 text-xs" data-chat-seen="">
              {(channel?.members?.length ?? 0) <= 2 ? t("Gesehen", "Seen") : t(`Gesehen von ${seenBy.join(", ")}`, `Seen by ${seenBy.join(", ")}`)}
            </p>
          )}
        </div>
        {conv.loaded && left !== null && (
          <div className="relative z-1 h-0">
            <button type="button" className="absolute bottom-2 left-1/2 inline-flex min-h-(--control-md) max-w-[calc(100%-var(--space-6))] -translate-x-1/2 items-center gap-2 rounded-control border border-border [background:var(--raised)] px-3 text-sm font-medium whitespace-nowrap text-foreground shadow-raised hover:[background:var(--hover)] pointer-coarse:min-h-(--control-touch) [&>svg]:flex-none [&>svg]:text-primary" onClick={() => { toLatest().catch(reportChatFailure); }}>
              <ArrowDown size={16} aria-hidden="true" />
              {arrived === 0 ? t("Zur neuesten Nachricht", "To the latest message") : arrived === 1 ? t("1 neue Nachricht", "1 new message") : t(`${arrived} neue Nachrichten`, `${arrived} new messages`)}
            </button>
          </div>
        )}
        {scheduled.length > 0 && (
          <details className="mx-4 mt-0 mb-1.5 text-sm text-secondary-text">
            <summary className="fold-summary cursor-pointer">{scheduled.length === 1 ? t("1 Nachricht geplant", "1 message scheduled") : t(`${scheduled.length} Nachrichten geplant`, `${scheduled.length} messages scheduled`)}</summary>
            <ul className="mx-0 mt-1 mb-0 list-none p-0">
              {scheduled.map((s) => (
                <li key={s.id}>
                  <time>{displayDateTime(new Date(s.sendAt))}</time>
                  <span>{s.text ?? t("Verschlüsselte Nachricht", "Encrypted message")}</span>
                  <button type="button" className="button compact" onClick={() => { dontSend(s).catch(reportChatFailure); }}>
                    {t("Nicht senden", "Don't send")}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
        <TypingLine ids={typers} people={people} />
        {channel && !channel.mayPost ? (
          <p className={cn(READONLY, "muted")}>{channel.archived ? t("Diese Unterhaltung ist archiviert.", "This conversation is archived.") : t("Du kannst hier nur lesen.", "You can only read here.")}</p>
        ) : channel && !channel.mayPostTop ? (
          // The channel's post rule (modules/chat/chat-rules.ts): new messages only
          // from editors or channel admins; with "threads only" one replies.
          <p className={cn(READONLY, "text-secondary-text")} data-chat-rule="">
            {channel.rules.post === "admins"
              ? t("Neue Beiträge schreiben hier nur Kanal-Admins.", "Only channel admins write new posts here.")
              : t("Neue Beiträge schreiben hier nur Bearbeiter und Kanal-Admins.", "Only editors and channel admins write new posts here.")}{" "}
            {channel.mayReply && t("Du kannst in Threads antworten.", "You can reply in threads.")}
          </p>
        ) : (
          <>
          {channel?.rules.slowMode && !channel.mayAdmin && (
            <p className="mx-4 mt-0 mb-1 text-sm text-muted-foreground" data-chat-slow="">
              {channel.rules.slowMode === 60
                ? t("Langsamer Modus: eine Nachricht pro Minute.", "Slow mode: one message per minute.")
                : channel.rules.slowMode < 60
                ? t(`Langsamer Modus: eine Nachricht alle ${channel.rules.slowMode} Sekunden.`, `Slow mode: one message every ${channel.rules.slowMode} seconds.`)
                : t(`Langsamer Modus: eine Nachricht alle ${Math.round(channel.rules.slowMode / 60)} Minuten.`, `Slow mode: one message every ${Math.round(channel.rules.slowMode / 60)} minutes.`)}
            </p>
          )}
          <ChatComposer
            key={channelId}
            draftKey={`chat:${me}:${channelId}`}
            deviceKey={keepsDrafts ? chatDraftKey(me, channelId) : undefined}
            label={placeholder}
            placeholder={placeholder}
            people={mentionable}
            channelMention={channel?.kind === "channel" && channel.mayMentionChannel}
            pages={composerPages}
            workspaceId={ctx.workspaceId}
            attach={!encrypted}
            upload={!encrypted ? (file) => (ctx.upload ? ctx.upload(channelId, file) : uploadToChat(channelId, file, t("Die Datei konnte nicht hochgeladen werden. Versuche es noch einmal.", "The file could not be uploaded. Try again."))) : undefined}
            clips={!encrypted}
            presence={presence}
            disabled={!channel || (encrypted && !keyOpen)}
            instant
            onSend={(text, files) => send(text, files)}
            schedule={(text, files, at) => send(text, files, null, false, undefined, at)}
            onTyping={sayTyping}
          />
          </>
        )}
      </section>
      {thread && (
        <aside
          className="chat-thread flex min-h-0 w-[min(26.25rem,42%)] landscape:[@media(max-height:31.25rem)]:[html.keyboard-docked_.app-shell.keyboard-open_&:focus-within]:w-full flex-col border-l border-l-border bg-background chat-narrow:w-full chat-narrow:[border-left:0]"
          aria-label={t("Thread", "Thread")}
          onKeyDown={(e) => {
            // What took the key itself (suggestions, an edit, a menu) keeps it.
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
            // Files attached to the reply are not kept as its text is.
            if (e.currentTarget.querySelector(".chat-composer-files")) return;
            e.preventDefault();
            closeThread();
          }}
        >
          <header className={CHAT_HEADER}>
            <h2 className="m-0 flex-1 truncate text-base">{t("Thread", "Thread")}</h2>
            <button type="button" className="icon-button" aria-label={t("Thread schließen", "Close thread")} onClick={closeThread}>
              <X size={18} />
            </button>
          </header>
          <ThreadMessages
            key={thread}
            label={t("Antworten", "Replies")}
            live={threadLive}
            last={threadState.parent ? (threadState.replies.at(-1)?.id ?? threadState.parent.id) : null}
            writing={!!threadState.replies.at(-1)?.pending}
            goal={target.thread === thread && target.id !== thread ? target.id : null}
          >
            {threadState.parent ? (
              renderList([threadState.parent, ...threadState.replies], true)
            ) : (
              <LoadState size="sm" error={threadState.error} onRetry={() => { threadState.reload().catch(chatRefreshFailed); }}>
                <p className={LOADING}>{t("Wird geladen …", "Loading …")}</p>
              </LoadState>
            )}
          </ThreadMessages>
          <TypingLine ids={threadTypers} people={people} />
          {mayPost && channel?.mayReply !== false && (
            <ThreadComposer
              key={thread}
              ctx={ctx}
              threadId={thread}
              deviceKey={keepsDrafts ? chatDraftKey(me, channelId, thread) : undefined}
              people={mentionable}
              channelMention={channel?.kind === "channel" && channel.mayMentionChannel}
              alsoChannel={channel?.mayAlsoChannel !== false}
              disabled={encrypted && !keyOpen}
              attach={!encrypted}
              presence={presence}
              upload={!encrypted ? (file) => uploadToChat(channelId, file, t("Die Datei konnte nicht hochgeladen werden. Versuche es noch einmal.", "The file could not be uploaded. Try again.")) : undefined}
              onSend={(text, files, also) => send(text, files, thread, also)}
              onTyping={sayThreadTyping}
            />
          )}
        </aside>
      )}
      {settings && channel && (
        <ChannelSettingsDialog
          ctx={ctx}
          channel={channel}
          onClose={() => setSettings(false)}
          onChanged={() => {
            loadChatList(ctx.workspaceId).catch(chatRefreshFailed);
            conv.catchUp().catch(chatRefreshFailed);
          }}
          onLeft={() => {
            setSettings(false);
            loadChatList(ctx.workspaceId).catch(chatRefreshFailed);
            onBack?.();
          }}
        />
      )}
      {makeOf && <MessageToDialog ctx={ctx} message={makeOf.m} kind={makeOf.kind} spaceId={channel?.spaceId ?? null} onClose={() => setMakeOf(null)} />}
      {remind && <RemindDialog message={remind} onClose={() => setRemind(null)} />}
      {unlock && <E2eeUnlockDialog open onClose={() => setUnlock(false)} onDone={() => setUnlock(false)} />}
    </div>
  );
}

function ThreadComposer({
  ctx,
  threadId,
  deviceKey,
  people,
  channelMention,
  alsoChannel,
  disabled,
  attach,
  presence,
  upload,
  onSend,
  onTyping,
}: {
  ctx: ChatContext;
  threadId: string;
  deviceKey?: string;
  people: readonly { id: string; name: string }[];
  channelMention: boolean;
  // "Auch in den Kanal senden": not with "threads only" (modules/chat/chat-rules.ts).
  alsoChannel: boolean;
  disabled: boolean;
  attach: boolean;
  presence: Readonly<Record<string, PersonPresence>>;
  upload?: (file: File) => Promise<MediaPick>;
  onSend: (text: string, files: MediaPick[], alsoChannel: boolean) => Promise<boolean>;
  onTyping: (active: boolean) => void;
}) {
  const t = useT();
  const [also, setAlso] = useState(false);
  return (
    <ChatComposer
      draftKey={`thread:${ctx.me.id}:${threadId}`}
      deviceKey={deviceKey}
      label={t("Antworten", "Reply")}
      placeholder={t("Antworten …", "Reply …")}
      people={people}
      channelMention={channelMention}
      pages={ctx.pages}
      workspaceId={ctx.workspaceId}
      attach={attach}
      upload={upload}
      presence={presence}
      disabled={disabled}
      autoFocus
      onTyping={onTyping}
      instant
      onSend={async (text, files) => {
        setAlso(false);
        return onSend(text, files, also && alsoChannel);
      }}
      extra={
        alsoChannel && <label className="order-2 flex flex-[1_0_100%] flex-row items-center gap-1.5 px-1.5 py-0 text-sm whitespace-nowrap text-secondary-text">
          <input type="checkbox" className="m-0 w-4 flex-none" checked={also} onChange={(e) => setAlso(e.target.checked)} />
          {t("Auch in den Kanal senden", "Also send to channel")}
        </label>
      }
    />
  );
}
