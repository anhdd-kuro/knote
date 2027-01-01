import { z, ZodError } from "zod";
import { checkOrigin, sessionIdentityFromRequest } from "@/modules/auth/auth";
import { HttpError } from "@/modules/platform/http-error";
import { allow } from "@/modules/platform/action-limits";
import { localeOfRequest, withRequestLocale } from "@/modules/platform/content-locale";
import { localizedMessage } from "@/modules/i18n/i18n-errors";
import { requireMailClient } from "@/modules/mail/mail-client-config";
import { ICON_BATCH, mailIcons, mailIconsOn } from "@/modules/mail/mail-icons";
import { serverError } from "@/modules/platform/request-context";
import { errorMessage } from "@/modules/platform/error-message";
import { readJsonLimited } from "@/modules/platform/request-body";

// Website icons beside mail (#1903, modules/mail/mail-icons.ts), for people who
// switched them on for one of their mail accounts.
// POST /api/mail/icons { domains: string[] }
//   → { icons: { [domain]: "data:image/png;base64,…" | null }, pending: string[] }
// A POST, so that no domain stands in an address: those end up in the
// access logs of reverse proxies.
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const LIMIT = [60, 60_000] as const;
const input = z.object({ domains: z.array(z.string().min(1).max(253)).min(1).max(ICON_BATCH) }).strict();

function failure(cause: unknown, req: Request) {
  const status = cause instanceof HttpError ? cause.status : cause instanceof ZodError || cause instanceof SyntaxError ? 400 : serverError(cause);
  if (status === 500) console.error(cause);
  const message = status === 500 ? "Fehler" : cause instanceof ZodError || cause instanceof SyntaxError ? "Ungültige Anfrage." : (errorMessage(cause) ?? "Fehler");
  return Response.json({ error: localizedMessage(message, localeOfRequest(req)) }, { status, headers });
}

export const POST = withRequestLocale(handlePOST);
async function handlePOST(req: Request) {
  try {
    await checkOrigin(req);
    const user = await sessionIdentityFromRequest(req);
    const policy = await requireMailClient(user);
    if (!user) throw new HttpError(401, "Nicht angemeldet.");
    if (!policy.icons) throw new HttpError(403, "Website-Symbole neben Mails sind auf dieser Instanz ausgeschaltet.");
    if (!(await mailIconsOn(user.id))) throw new HttpError(403, "Website-Symbole neben Mails sind bei dir ausgeschaltet.");
    if (!allow(`mail-icons:${user.id}`, ...LIMIT)) throw new HttpError(429, "Zu viele Anfragen in kurzer Zeit. Bitte später erneut versuchen.");
    const { domains } = input.parse(await readJsonLimited(req, 16_384));
    return Response.json(await mailIcons(user.id, domains), { headers });
  } catch (e) {
    return failure(e, req);
  }
}
