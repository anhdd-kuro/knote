"use client";
import { errorMessage } from "@/modules/platform/error-message";
import { displayDateTime } from "@/modules/shared/display-date";
import { useState, useRef } from "react";
import { useHydrated } from "@tanstack/react-router";
import { jsonPost, serverJson } from "@/modules/platform/server-fetch";
import { useT } from "@/modules/i18n/ui/i18n";
import type { customerTicket } from "../service-desk";
import { PublicBrand, type BrandHead } from "@/modules/publishing/ui/public-brand";
import { NoScriptNote } from "@/modules/ui/ui/no-script-note";

type Ticket = Awaited<ReturnType<typeof customerTicket>>;

// The customer's view of their request: status, their answers and the
// conversation with the team, with a reply box.
export default function TicketClient({ token, initial, brand }: { token: string; initial: Ticket; brand: BrandHead }) {
  const t = useT();
  const hydrated = useHydrated();
  const [ticket, setTicket] = useState(initial),
    [body, setBody] = useState(""),
    [busy, setBusy] = useState(false),
    [sent, setSent] = useState(false),
    [error, setError] = useState("");
  // The server and the visitor can be in different time zones.
  const field = useRef<HTMLTextAreaElement>(null);
  const date = (at: number) => hydrated ? displayDateTime(at) : `${displayDateTime(at, "UTC")} UTC`;
  return (
    <main className="public-page max-w-170">
      <PublicBrand brand={brand} />
      <p className="text-md font-semibold text-primary">{ticket.title}</p>
      <h1 className="mx-0 mt-1 mb-1.5 font-display text-[2.125rem] leading-[1.15] font-display-face [font-feature-settings:normal]">{ticket.subject || t("Deine Anfrage", "Your request")}</h1>
      <p className="muted">
        {t("Eingegangen am", "Received on")} {date(ticket.created_at)}
      </p>
      {ticket.status.length > 0 && (
        <dl className="ticket-status mx-0 mt-5.5 mb-2 flex flex-wrap gap-2.5" aria-label={t("Stand", "Status")}>
          {ticket.status.map((s) => (
            <div key={s.id} className="min-w-35 rounded-md border border-border bg-surface px-3.5 py-2.5">
              <dt className="text-sm font-semibold text-muted-foreground">{s.name}</dt>
              <dd className="mx-0 mt-0.5 mb-0 text-[1.0625rem] font-semibold">{s.value || "–"}</dd>
            </div>
          ))}
        </dl>
      )}
      <section className="mt-8.5">
        <h2 className="mb-3 text-lg">{t("Unterhaltung", "Conversation")}</h2>
        {ticket.messages.length === 0 && (
          <p className="muted">{t("Noch keine Nachrichten. Das Team meldet sich hier.", "No messages yet. The team will answer here.")}</p>
        )}
        <ol className="ticket-messages mx-0 mt-0 mb-3.5 display-grid list-none gap-2.5 p-0">
          {ticket.messages.map((m) => (
            <li key={m.id} className={m.team ? "team border-transparent bg-blue-light max-w-[88%] rounded-[0.75rem] border px-3.5 py-2.5" : "customer border-border bg-background max-w-[88%] rounded-[0.75rem] border px-3.5 py-2.5 [justify-self:end]"}>
              <div className="mb-1 flex items-baseline gap-2.5 text-sm-plus">
                <strong>{m.team ? m.name || t("Team", "Team") : t("Du", "You")}</strong>
                <time className="text-muted-foreground" dateTime={new Date(m.created_at).toISOString()}>{date(m.created_at)}</time>
              </div>
              <p className="m-0 whitespace-pre-wrap wrap-anywhere">{m.body}</p>
            </li>
          ))}
        </ol>
        <NoScriptNote />
        <form
          className="display-grid gap-2"
          method="post" action="/api/auth/no-script"
          aria-busy={!hydrated || busy}
          onSubmit={async (e) => {
            e.preventDefault();
            const reply = body.trim();
            if (!hydrated || busy || !reply) return;
            setBusy(true);
            setError("");
            setSent(false);
            try {
              const data = await serverJson<Ticket>(t, `/api/tickets/${token}`, jsonPost({ body }));
              // A stale thread can already contain the same text. Only clear
              // this draft when the response includes a new customer message.
              const previous = new Set(ticket.messages.map((m) => m.id));
              if (
                !Array.isArray(data?.status) ||
                !Array.isArray(data.answers) ||
                !Array.isArray(data.messages) ||
                !data.messages.some((m) => m.team === false && m.body === reply && m.id && !previous.has(m.id))
              ) {
                throw new Error(t("Nachricht konnte nicht gesendet werden. Versuche es noch einmal.", "The message could not be sent. Try again."));
              }
              setTicket(data);
              setBody("");
              setSent(true);
              // The button is off again without text: go on writing here.
              field.current?.focus({ preventScroll: true });
            } catch (e) {
              setError(errorMessage(e) ?? "");
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className="display-grid gap-1.5 text-md font-semibold">
            {t("Antwort an das Team", "Reply to the team")}
            <textarea className="w-full resize-y"
              ref={field}
              value={body}
              maxLength={5000}
              rows={4}
              onChange={(e) => {
                setBody(e.target.value);
                setSent(false);
              }}
              disabled={!hydrated}
              readOnly={busy}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary [justify-self:start]" disabled={!hydrated || busy || !body.trim()}>
            {busy ? t("Wird gesendet …", "Sending …") : t("Antwort senden", "Send reply")}
          </button>
          <span className="muted" role="status">
            {sent && t("Deine Antwort ist beim Team.", "The team has your reply.")}
          </span>
        </form>
      </section>
      {ticket.answers.length > 0 && (
        <section className="mt-8.5">
          <h2 className="mb-3 text-lg">{t("Deine Angaben", "What you sent")}</h2>
          <dl className="display-grid gap-3">
            {ticket.answers.map((a) => (
              <div key={a.id}>
                <dt className="text-sm font-semibold text-muted-foreground">{a.name}</dt>
                <dd className="mx-0 mt-0.5 mb-0 whitespace-pre-wrap wrap-anywhere">{a.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <p className="muted mt-8.5 text-sm-plus">
        {t(
          "Behalte diesen Link für dich – wer ihn hat, kann die Anfrage sehen und beantworten.",
          "Keep this link to yourself – anyone who has it can see and answer the request.",
        )}
      </p>
    </main>
  );
}
