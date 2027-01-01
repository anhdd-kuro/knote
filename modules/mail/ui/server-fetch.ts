// "Neue Mails auf dem Server abrufen" in the browser (#1981,
// modules/mail/mail-fetch.ts, /api/mail/fetch): switched on in the unlocked mail
// settings, one account's sign-in goes to the server. While mail is unlocked
// this keeps the two in step: a changed password is handed over again, an
// account that left the vault or became a shared mailbox is switched off.
import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { MailClientBoot } from "@/modules/shared/types";
import { useAbortableTask } from "@/modules/ui/ui/use-abortable-task";
import type { MailAccount } from "@/modules/mail/mail-app/accounts";
import type { MailFetchInput, MailFetchStatus } from "@/modules/mail/mail-fetch";
import { setServerMailUnread } from "@/modules/mail/mail-unread";
type FetchRuntime = {
  boot: Pick<MailClientBoot, "fetch">;
  getSnapshot: () => { phase: string; accounts: MailAccount[] };
  subscribe: (listener: () => void) => () => void;
  shareOf: (id: string) => { shareId: string } | null;
};

let status: MailFetchStatus[] | null = null;
const listeners = new Set<() => void>();

function took(accounts: MailFetchStatus[]) {
  status = accounts;
  setServerMailUnread(accounts.filter((a) => a.state !== "auth"));
  for (const listener of listeners) listener();
}
const fetchAnswer = z.object({
  error: z.string().optional(),
  accounts: z.array(z.object({
    accountId: z.string(),
    state: z.enum(["ok", "auth", "tls", "host", "network"]),
    unread: z.number(),
    checkedAt: z.number(),
    attachments: z.boolean(),
    note: z.enum(["storage", "target", "size", "failed"]).nullable(),
    folder: z.object({ id: z.string(), title: z.string() }).nullable(),
  })).optional(),
});
async function request(body?: MailFetchInput, signal?: AbortSignal): Promise<MailFetchStatus[]> {
  const response = await fetch("/api/mail/fetch", {
    method: body ? "POST" : "GET",
    cache: "no-store",
    signal,
    credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const answer = fetchAnswer.parse(await response.json().catch(() => ({})));
  if (!response.ok || !answer.accounts) throw new Error(answer.error || "");
  took(answer.accounts);
  return answer.accounts;
}

// Microsoft's sign-in for browsers ends after a day and changes with every
// use, so a second holder would lose it (docs/specs/mail.md).
export const fetchable = (account: MailAccount) => account.auth.kind === "password";
const signInOf = (account: MailAccount) =>
  account.auth.kind === "password" ? { accountId: account.id, host: account.imap.host, user: account.imap.user || account.email, password: account.auth.password } : null;

export async function setServerFetch(account: MailAccount, on: boolean) {
  const signIn = signInOf(account);
  await request(on && signIn ? { action: "on", ...signIn } : { action: "off", accountId: account.id });
}
export const setServerAttachments = (account: MailAccount, on: boolean, workspaceId: string) => request({ action: "attachments", accountId: account.id, on, workspaceId: on ? workspaceId : undefined });
// The account was removed or shared.
export async function forgetServerFetch(accountId: string) {
  if (status && !status.some((a) => a.accountId === accountId)) return;
  await request({ action: "off", accountId });
}
export function forgetAllServerFetch() {
  took([]);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const readStatus = (signal: AbortSignal) => request(undefined, signal);
// null: not asked yet.
export function useServerFetch() {
  useAbortableTask(readStatus, { onError: () => console.warn("Mail: server fetch status not read") });
  return useSyncExternalStore(subscribe, () => status, () => null);
}

const installed = new WeakSet<FetchRuntime>();
export function installServerFetchSync(runtime: FetchRuntime) {
  if (!runtime.boot.fetch || installed.has(runtime)) return;
  installed.add(runtime);
  // What was handed over since unlocking, to send only what changed; gone with the lock.
  const handed = new Map<string, string>();
  let lastAccounts: MailAccount[] | null = null;
  let lastPhase = "";
  let queue: Promise<void> = Promise.resolve();
  const sync = async (unlocked: boolean) => {
    const own = () => runtime.getSnapshot().accounts.filter((a) => !runtime.shareOf(a.id));
    const on = unlocked || !status ? await request() : status;
    for (const { accountId } of on) {
      if (runtime.getSnapshot().phase !== "unlocked") return;
      const account = own().find((a) => a.id === accountId);
      const signIn = account && signInOf(account);
      if (signIn) {
        const value = JSON.stringify(signIn);
        if (handed.get(accountId) === value) continue;
        await request({ action: "renew", ...signIn });
        handed.set(accountId, value);
        continue;
      }
      // Not in the vault: off, but only right after unlocking, when it was
      // just read. A tab open for longer may not know an account added
      // elsewhere.
      if (account || unlocked) await request({ action: "off", accountId });
    }
  };
  const changed = () => {
    const { phase, accounts } = runtime.getSnapshot();
    const unlocked = phase === "unlocked" && lastPhase !== "unlocked";
    if (phase === lastPhase && accounts === lastAccounts) return;
    lastPhase = phase;
    lastAccounts = accounts;
    if (phase !== "unlocked") return handed.clear();
    queue = queue.then(() => sync(unlocked)).catch(() => console.warn("Mail: server fetch not synced"));
  };
  runtime.subscribe(changed);
  changed();
}
