import { notFound, redirect } from "@tanstack/react-router"
import { currentUser } from "@/modules/auth/auth"
import { legalLinks } from "@/modules/platform/legal-links"
import { requestLocale, serverT } from "@/modules/auth/i18n-server"

export async function remoteData(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound()
  if (!(await currentUser())) throw redirect({ href: "/api/auth/login?returnTo=" + encodeURIComponent("/remote/" + id), statusCode: 307 })
  return { title: (await serverT())("Fernbedienung der Präsentation", "Presentation remote") }
}

export async function guestPage(kind: "meeting" | "invitation" | "screen") {
  const t = await serverT()
  const title = kind === "meeting" ? t("Besprechung", "Meeting")
    : kind === "invitation" ? t("Einladung", "Invitation")
    : t("Bildschirm teilen", "Share screen")
  return { title, footer: { links: legalLinks(), locale: await requestLocale() } }
}
