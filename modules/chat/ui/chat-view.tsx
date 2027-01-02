"use client";
// The chat's screen (#951): #chat shows every conversation (channels by
// space, direct messages, with "Neuer Kanal" and "Neue Direktnachricht" –
// the way in on phones), #chat/<conversation> the conversation itself, in
// the main area or the split view (modules/app-shell/ui/workspace-app.tsx). Loaded
// only when the chat opens: the document page's code stays as it was.
import type { ChatContext } from "@/modules/chat/ui/chat-context";
export type { ChatContext } from "@/modules/chat/ui/chat-context";
import "@/modules/chat/ui/chat.css";
import { cn } from "@/modules/ui/cn";
import { useState } from "react";
import { loadView } from "@/modules/ui/ui/load-view";
import dynamic from "@/modules/ui/ui/lazy-view";
import { At, Plus, Smiley } from "@phosphor-icons/react";
import { useT } from "@/modules/i18n/ui/i18n";
import { LoadState } from "@/modules/ui/ui/load-state";
import { ListSkeleton } from "@/modules/ui/ui/skeleton";
import { requestChatList, useChatList } from "./chat-store";
import { useChatWords } from "./chat-names";
import { PresenceDot, usePresence } from "./presence";
import { ConversationIcon, MutedMark, rowState } from "./row-state";
const NO_CHANNELS: ChannelSummary[] = [];
import { ChatConversation } from "./chat-conversation";
import { chatHash, conversationTitle, type ChatPlace } from "@/modules/chat/chat-client";
import type { ChannelSummary } from "@/modules/chat/chat";

const NewChannelDialog = dynamic(() => loadView(() => import("./chat-dialogs").then((m) => ({ default: m.NewChannelDialog }))), { ssr: false });
const NewDirectDialog = dynamic(() => loadView(() => import("./chat-dialogs").then((m) => ({ default: m.NewDirectDialog }))), { ssr: false });
const StatusDialog = dynamic(() => loadView(() => import("./chat-dialogs").then((m) => ({ default: m.StatusDialog }))), { ssr: false });

const GROUP_HEADING = cn("mx-0 mt-5 mb-1.5 text-sm wrap-anywhere text-muted-foreground");
const GROUP_LIST = cn("m-0 list-none p-0");

export default function ChatView({ ctx, place, pane = false }: { ctx: ChatContext; place: ChatPlace; pane?: boolean }) {
  if (place.channelId)
    return (
      <div className="flex h-full min-h-0 flex-col">
        <ChatConversation key={place.channelId} ctx={ctx} channelId={place.channelId} messageId={place.messageId} pane={pane} onBack={() => ctx.navigate(chatHash())} />
      </div>
    );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ChatOverview ctx={ctx} />
    </div>
  );
}

export function ChatOverview({ ctx }: { ctx: ChatContext }) {
  const t = useT();
  const { list, error } = useChatList(ctx.workspaceId);
  const [dialog, setDialog] = useState<"channel" | "direct" | "status" | null>(null);
  const presence = usePresence(ctx.workspaceId);
  const words = useChatWords(list?.channels ?? NO_CHANNELS);
  const mayCreate = ctx.writableSpaces === null || ctx.writableSpaces.size > 0;
  const row = (c: ChannelSummary) => {
    const { badge, muted, stateText } = rowState(c, t);
    const others = (c.members ?? []).filter((m) => m.id !== ctx.me.id);
    return (
      <li key={c.id}>
        <a href={`#${chatHash(c.id)}`} className={cn("flex items-center gap-2.5 rounded-control px-2.5 py-2 text-secondary-text no-underline hover-hover:hover-any:bg-hover focus-visible:bg-hover", (badge.count || badge.dot) && "font-semibold text-foreground", muted && "text-muted-foreground")}>
          <ConversationIcon conversation={c} userId={ctx.me.id} />
          <span className="min-w-0 flex-1 truncate">
            {conversationTitle(c, ctx.me.id, words)}
            {stateText && <span className="sr-only">, {stateText}</span>}
          </span>
          {c.joined === false && <span className="chip">{t("Nicht beigetreten", "Not joined")}</span>}
          {c.kind === "direct" && others.length === 1 && <PresenceDot presence={presence[others[0].id]} withStatus className="ms-auto" />}
          {c.archived && <span className="chip">{t("Archiviert", "Archived")}</span>}
          {badge.count > 0 ? (
            <span className={cn("notification-count rounded-control", !badge.strong && "bg-hover text-secondary-text")} aria-hidden="true">
              {badge.count}
            </span>
          ) : badge.dot ? (
            <span className="chat-nav-dot ml-auto size-2 shrink-0 rounded-full bg-primary" aria-hidden="true" />
          ) : muted ? (
            <MutedMark />
          ) : null}
        </a>
      </li>
    );
  };
  const bySpace = ctx.spaces
    .filter((s) => !s.deleted_at)
    .map((s) => ({ space: s, channels: (list?.channels ?? []).filter((c) => c.spaceId === s.id) }))
    .filter((g) => g.channels.length);
  return (
    // At the top: the pane is a column, where the frame's automatic margins
    // put a short list in the middle of the height (#1595).
    <div className="chat-overview utility-content my-0 w-full chat-narrow:px-4 chat-narrow:pt-6 chat-narrow:pb-20">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="m-0 text-lg">{t("Chat", "Chat")}</h1>
        <div className="no-select flex flex-wrap gap-2">
          {mayCreate && (
            <button type="button" className="button" onClick={() => setDialog("channel")}>
              <Plus size={15} aria-hidden="true" /> {t("Neuer Kanal", "New channel")}
            </button>
          )}
          <button type="button" className="button" onClick={() => setDialog("direct")}>
            <At size={15} aria-hidden="true" /> {t("Neue Direktnachricht", "New direct message")}
          </button>
          <button type="button" className="button" onClick={() => setDialog("status")}>
            <Smiley size={15} aria-hidden="true" /> {t("Status", "Status")}
          </button>
        </div>
      </header>
      {!list && (
        <LoadState error={error} onRetry={() => requestChatList(ctx.workspaceId, true)}>
          <ListSkeleton rows={4} avatar />
        </LoadState>
      )}
      {list && !list.enabled && <p className="muted">{t("Der Chat ist in diesem Arbeitsbereich ausgeschaltet.", "Chat is switched off in this workspace.")}</p>}
      {bySpace.map((g) => (
        <section key={g.space.id}>
          <h2 className={GROUP_HEADING}>{g.space.name}</h2>
          <ul className={GROUP_LIST}>{g.channels.map(row)}</ul>
        </section>
      ))}
      {list && (
        <section>
          <h2 className={GROUP_HEADING}>{t("Direktnachrichten", "Direct messages")}</h2>
          {!list.direct.length ? <p className="muted">{t("Noch keine Direktnachrichten.", "No direct messages yet.")}</p> : <ul className={GROUP_LIST}>{list.direct.map(row)}</ul>}
        </section>
      )}
      {dialog === "channel" && <NewChannelDialog ctx={ctx} onClose={() => setDialog(null)} />}
      {dialog === "direct" && <NewDirectDialog ctx={ctx} onClose={() => setDialog(null)} />}
      {dialog === "status" && <StatusDialog workspaceId={ctx.workspaceId} onClose={() => setDialog(null)} />}
    </div>
  );
}
