"use client";
// What a conversation's row shows, the same in the sidebar (chat-nav.tsx) and
// in the overview (chat-view.tsx): its icon, and in words for the row's name
// its unread messages and whether it is muted.
import { AVATAR_PRESENCE, NAV_EMOJI, NAV_ICON } from "./chat-classes";
import { cn } from "@/modules/ui/cn";
import type { ReactNode } from "react";
import { BellSlash, Hash, Lock, SpeakerHigh, UsersThree } from "@phosphor-icons/react";
import { Avatar } from "@/modules/ui/ui/ui";
import { badgeOf, mutedNow } from "@/modules/chat/chat-client";
import type { ChannelSummary } from "@/modules/chat/chat";

export function rowState(c: ChannelSummary, t: (de: string, en: string) => string) {
  const badge = badgeOf(c);
  const unread =
    badge.count > 0
      ? c.mentions > 0 && c.kind === "channel"
        ? c.mentions === 1 ? t("1 Erwähnung", "1 mention") : t(`${c.mentions} Erwähnungen`, `${c.mentions} mentions`)
        : t(`${badge.count} ungelesen`, `${badge.count} unread`)
      : badge.dot
        ? t("Neue Nachrichten", "New messages")
        : "";
  const muted = mutedNow(c);
  const stateText = [unread, muted && t("Stumm", "Muted")].filter(Boolean).join(", ");
  return { badge, muted, stateText, className: `${badge.count || badge.dot ? " unread" : ""}${muted ? " muted" : ""}` };
}

// A muted conversation (for good or for a while): a small crossed-out bell
// where its number would be. Said through the row's name (stateText).
export const MutedMark = () => <BellSlash className="chat-muted-mark ml-auto shrink-0 text-muted-foreground" size={14} aria-hidden="true" />;

// `children`: on the picture of a direct message's person (who is online).
export function ConversationIcon({ conversation: c, userId, sidebar, children }: { conversation: ChannelSummary; userId: string; sidebar?: string; children?: ReactNode }) {
  const others = (c.members ?? []).filter((m) => m.id !== userId);
  return (
    <span className={sidebar ?? cn(NAV_ICON, c.kind === "direct" && "w-[1.4375rem]")} aria-hidden="true">
      {c.kind === "direct" ? (
        others.length === 1 ? (
          <span className={AVATAR_PRESENCE}>
            <Avatar name={others[0].name} userId={others[0].id} small />
            {children}
          </span>
        ) : (
          <UsersThree size={sidebar ? "100%" : 16} />
        )
      ) : c.rules?.voice ? (
        <SpeakerHigh size={sidebar ? "100%" : 15} />
      ) : c.icon ? (
        <span className={sidebar ? "overflow-visible text-(length:--sidebar-list-icon-size) leading-none" : NAV_EMOJI}>{c.icon}</span>
      ) : c.private ? (
        <Lock size={sidebar ? "100%" : 15} />
      ) : (
        <Hash size={sidebar ? "100%" : 15} />
      )}
    </span>
  );
}
