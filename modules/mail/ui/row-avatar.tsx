"use client";
// The round sign before a row of the message list when website icons are on
// (#1903): the initials at once, the website's icon in their place as soon
// as this Flowplan server has it (modules/mail/mail-icons.ts).
import { useCallback, useSyncExternalStore } from "react";
import type { ListedEnvelope } from "@/modules/mail/mail-app/inbox";
import { initialsOf, rowDomain, rowPerson, type SiteIcons } from "@/modules/mail/mail-app/site-icons";
import { useMail } from "./use-mail";

export function RowAvatar({ envelope: e }: { envelope: ListedEnvelope }) {
  const { runtime, snapshot } = useMail();
  const folder = (snapshot.folders[e.account] ?? []).find((f) => f.path === e.folder) ?? null;
  const domain = snapshot.settings.iconAccounts.includes(e.account) ? rowDomain(e, folder) : null;
  const icon = useSiteIcon(runtime.siteIcons, domain);
  return (
    <span className="mail-row-avatar" data-icon={icon ? "" : undefined} aria-hidden="true">
      {icon ? <img src={icon} alt="" width={20} height={20} draggable={false} /> : initialsOf(rowPerson(e, folder))}
    </span>
  );
}

function useSiteIcon(icons: SiteIcons, domain: string | null) {
  const subscribe = useCallback((listener: () => void) => {
    if (domain) icons.want(domain);
    return icons.subscribe(listener);
  }, [icons, domain]);
  return useSyncExternalStore(subscribe, () => icons.get(domain), () => null);
}
