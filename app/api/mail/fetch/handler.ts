// Register the command runner used to create private attachment folders.
import "@/modules/api/api";
import { ZodError } from "zod";
import { checkOrigin, sessionIdentityFromRequest } from "@/modules/auth/auth";
import { HttpError } from "@/modules/platform/http-error";
import { allow } from "@/modules/platform/action-limits";
import { localeOfRequest, withRequestLocale } from "@/modules/platform/content-locale";
import { localizedMessage } from "@/modules/i18n/i18n-errors";
import { requireMailClient } from "@/modules/mail/mail-client-config";
import { changeMailFetch, mailFetchInput, mailFetchStatus } from "@/modules/mail/mail-fetch";
import { serverError } from "@/modules/platform/request-context";
import { readJsonLimited } from "@/modules/platform/request-body";

// Mail checked by the server (#1981, modules/mail/mail-fetch.ts): only with the
// session cookie of the person whose account it is, no API tokens, 404 while
// the mail client is off. The sign-in goes in and never comes out.
// GET  /api/mail/fetch  → { accounts: MailFetchStatus[] }
// POST /api/mail/fetch  { action: "on" | "renew", accountId, host, user, password }
//                       { action: "off", accountId }
//                       { action: "attachments", accountId, on, workspaceId? }
//                       → { accounts: MailFetchStatus[] }

const headers = { "Cache-Control": "no-store" };
// Each one may sign in to a mail server.
const LIMIT = [30, 60_000] as const;

function failure(e: unknown, req: Request) {
  const status = e instanceof HttpError ? e.status : e instanceof ZodError || e instanceof SyntaxError ? 400 : serverError(e);
  if (status === 500) console.error(e);
  const message = status === 500 ? "Fehler" : e instanceof ZodError || e instanceof SyntaxError ? "Ungültige Anfrage." : e instanceof Error ? e.message : "Fehler";
  return Response.json({ error: localizedMessage(message, localeOfRequest(req)) }, { status, headers });
}

export const GET = withRequestLocale(handleGET);
async function handleGET(req: Request) {
  try {
    const user = await sessionIdentityFromRequest(req);
    await requireMailClient(user);
    if (!user) throw new HttpError(401, "Nicht angemeldet.");
    return Response.json({ accounts: await mailFetchStatus(user.id) }, { headers });
  } catch (e) {
    return failure(e, req);
  }
}

export const POST = withRequestLocale(handlePOST);
async function handlePOST(req: Request) {
  try {
    await checkOrigin(req);
    const user = await sessionIdentityFromRequest(req);
    const policy = await requireMailClient(user);
    if (!user) throw new HttpError(401, "Nicht angemeldet.");
    if (!allow(`mail-fetch:${user.id}`, ...LIMIT)) throw new HttpError(429, "Zu viele Anfragen in kurzer Zeit. Bitte später erneut versuchen.");
    const input = mailFetchInput.parse(await readJsonLimited(req, 8192));
    return Response.json({ accounts: await changeMailFetch(user, policy, input) }, { headers });
  } catch (e) {
    return failure(e, req);
  }
}
