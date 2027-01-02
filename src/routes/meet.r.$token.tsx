import { LegalFooter } from "@/modules/ui/ui/legal-footer"
import { createServerOnlyFn } from "@tanstack/react-start"
import { guestPage } from "../server/displays"
import { createFileRoute } from "@tanstack/react-router"
import { InvitationAnswer } from "@/modules/scheduling/ui/invitation-answer"

const readPage = createServerOnlyFn(guestPage)
export const Route = createFileRoute("/meet/r/$token")({
  loader: () => readPage("invitation"),
  head: ({ loaderData }) => ({ meta: [{ title: loaderData?.title }, { name: "referrer", content: "no-referrer" }, { name: "robots", content: "noindex, nofollow" }] }),
  headers: () => ({ "Referrer-Policy": "no-referrer" }),
  preload: false,
  component: Page,
})

function Page() {
  const { footer } = Route.useLoaderData()
  const { token } = Route.useParams()
  return <InvitationAnswer token={token} footer={<LegalFooter {...footer} />} />
}
