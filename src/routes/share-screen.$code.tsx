import { LegalFooter } from "@/modules/ui/ui/legal-footer"
import { createServerOnlyFn } from "@tanstack/react-start"
import { guestPage } from "../server/displays"
import { createFileRoute } from "@tanstack/react-router"
import { ShareScreen } from "@/modules/displays/ui/share-screen"
import { shareCode, shareScreenPage } from "../share-screen"

const readPage = createServerOnlyFn(guestPage)
export const Route = createFileRoute("/share-screen/$code")({
  ...shareScreenPage,
  loader: () => readPage("screen"),
  head: ({ loaderData }) => ({ meta: [{ title: loaderData?.title }, { name: "referrer", content: "no-referrer" }, { name: "robots", content: "noindex, nofollow" }] }),
  component: Page,
})

function Page() {
  const { footer } = Route.useLoaderData()
  return <ShareScreen initial={shareCode(Route.useParams().code)} footer={<LegalFooter {...footer} />} />
}
