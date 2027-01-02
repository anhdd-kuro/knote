"use client";
// Pages and records that name this page or record without linking to it;
// "Verlinken" turns the first mention there into a link.
import { documentError, documentFailed, useDocumentScope } from "./document-action";
import { useT } from "@/modules/i18n/ui/i18n";
import { useCallback, useState } from "react";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import { CaretRight, LinkSimple } from "@phosphor-icons/react";
import { api, PageIcon } from "@/modules/ui/ui/ui";
import { recordPart } from "@/modules/databases/record-context-client";
import { useDiscoveryLists, useDiscoveryListsSaved } from "@/modules/documents/discovery-lists-client";
import { DiscoveryGroups } from "./discovery-groups";

export type Mention = { id: string; rowId?: string; pageTitle?: string; title: string; icon: string; snippet: string; alias?: string; space?: { id: string; name: string } };
const busyKey = (mention: Mention) => mention.rowId || mention.id;

export function UnlinkedMentions({
  pageId,
  rowId,
  editable,
  onOpen,
  onLinked,
  onError,
}: {
  pageId: string;
  rowId?: string;
  editable: boolean;
  onOpen: (id: string, rowId?: string) => void;
  onLinked: () => void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [open, setOpen] = useState(false);
  // Another choice of what is left out (#2011): asked for again.
  const saved = useDiscoveryListsSaved();
  const current = useDocumentScope(JSON.stringify([pageId, rowId, saved]));
  const load = useCallback((first = false) => {
      const own = () =>
        api<{ mentions: Mention[] }>(rowId ? `/api/pages/${pageId}/rows/${rowId}/unlinked` : `/api/pages/${pageId}/unlinked`);
      // A record's first load comes with the record view's other parts.
      return (first && rowId ? recordPart(pageId, rowId, "unlinked", own) : own())
        .then((result) => {
          if (current()) setMentions(result.mentions);
        })
        .catch(() => {
          if (current()) setMentions([]);
        });
    }, [pageId, rowId, current]);
  const scopeKey = JSON.stringify([pageId, rowId]);
  const [scopeSeen, setScopeSeen] = useState(scopeKey);
  if (scopeSeen !== scopeKey) {
    setScopeSeen(scopeKey);
    setMentions([]);
  }
  const loadFirst = useCallback(() => load(true), [load]);
  useAbortableTask(loadFirst, { onError: documentFailed });
  if (!mentions.length) return null;
  return (
    <section className="unlinked-mentions">
      <button type="button" className="unlinked-toggle related-pages-toggle inline-flex items-center gap-fixed-6 [font-weight:600]" aria-expanded={open} onClick={() => setOpen(!open)}>
        <CaretRight size={13} weight="bold" className="page-properties-caret" aria-hidden />
        <span className="related-pages-label">{t("Nicht verlinkte Erwähnungen", "Unlinked mentions")}</span> <span className="related-pages-count">· {mentions.length}</span>
      </button>
      {open && (
        <MentionList
          mentions={mentions}
          target={{ pageId, rowId }}
          editable={editable}
          onOpen={onOpen}
          onError={onError}
          onLinked={async () => {
            await load();
            onLinked();
          }}
        />
      )}
    </section>
  );
}

// The mentions themselves, also in the block (#2011,
// modules/documents/ui/page-blocks-view.tsx): cards with the sentence, or links.
export function MentionList({
  mentions,
  target,
  editable,
  onOpen,
  onLinked,
  onError,
}: {
  mentions: Mention[];
  target: { pageId: string; rowId?: string };
  editable: boolean;
  onOpen: (id: string, rowId?: string) => void;
  onLinked: () => Promise<void> | void;
  onError: (message: string) => void;
}) {
  const t = useT();
  const { mentions: look } = useDiscoveryLists();
  const [busy, setBusy] = useState("");
  const link = async (mention: Mention) => {
    setBusy(busyKey(mention));
    try {
      await api("/api/command", { action: "mention.link", pageId: mention.id, rowId: mention.rowId, targetId: target.pageId, targetRowId: target.rowId });
      await onLinked();
    } catch (e) {
      onError(documentError(e));
    } finally {
      setBusy("");
    }
  };
  return (
    <DiscoveryGroups list="mentions" items={mentions}>
      {(items, grouped) => (
        <ul className={look === "link" ? "unlinked-links" : undefined}>
          {items.map((mention) => (
            <li key={`${mention.id}-${mention.rowId || ""}`}>
              <button type="button" className="unlinked-page inline-flex items-center gap-fixed-6 [font-weight:550] [justify-self:start]" title={look === "link" ? mention.snippet : undefined} onClick={() => onOpen(mention.id, mention.rowId)}>
                <PageIcon name={mention.icon} size={15} />
                {mention.title}
                {mention.alias && <span className="alias-hit text-secondary-text [font-weight:400]"> · {mention.alias}</span>}
                {mention.pageTitle && grouped !== "database" && <small className="muted">{mention.pageTitle}</small>}
              </button>
              {look === "card" && <span className="unlinked-snippet col-1 [font-size:var(--text-md)]">{mention.snippet}</span>}
              {editable && (
                <button type="button" className="button compact" disabled={busy === busyKey(mention)} onClick={() => link(mention).catch(documentFailed)}>
                  <LinkSimple size={14} /> {t("Verlinken", "Link||action")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </DiscoveryGroups>
  );
}
