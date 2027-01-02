import { translatorFor } from "@/modules/i18n/i18n-labels"
import { requestLocale } from "@/modules/auth/i18n-server"
import { HttpError } from "@/modules/platform/http-error"
import { withContentLocale } from "@/modules/platform/content-locale"
import { brandHead } from "@/modules/publishing/publication-meta"
import { legalLinks } from "@/modules/platform/legal-links"
import { customerTicket, ticketWorkspace } from "@/modules/forms/service-desk"

export async function ticketData(token: string) {
  const locale = await requestLocale()
  const t = translatorFor(locale)
  const page = { pageTitle: t("Deine Anfrage", "Your request"), footer: { links: legalLinks(), locale } }
  try {
    const ticket = await withContentLocale(locale, () => customerTicket(token))
    return { ...page, kind: "ticket" as const, token, ticket, brand: await brandHead(await ticketWorkspace(token)) }
  } catch (error) {
    return {
      ...page,
      brand: await brandHead(),
      kind: "error" as const,
      title: t("Anfrage", "Request"),
      message:
        error instanceof HttpError && error.status === 404
          ? t(
              "Diese Anfrage gibt es nicht oder nicht mehr. Prüfe den Link aus deiner E-Mail.",
              "This request does not exist or no longer exists. Check the link from your e-mail.",
            )
          : t("Die Anfrage konnte nicht geladen werden. Lade die Seite neu.", "The request could not be loaded. Reload the page."),
    }
  }
}
