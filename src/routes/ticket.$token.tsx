import { LegalFooter } from "@/modules/ui/ui/legal-footer"
import { PublicBrand } from "@/modules/publishing/ui/public-brand"
import { createFileRoute } from "@tanstack/react-router"
import { createServerOnlyFn } from "@tanstack/react-start"
import TicketClient from "@/modules/forms/ui/ticket-client"
import { ticketData } from "../server/ticket"

const readTicket = createServerOnlyFn(ticketData)
export const Route = createFileRoute("/ticket/$token")({
  loader: ({ params }) => readTicket(params.token),
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData?.pageTitle },
      { name: "referrer", content: "no-referrer" },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  headers: () => ({ "Referrer-Policy": "no-referrer" }),
  staleTime: Infinity,
  preload: false,
  component: Ticket,
})

function Ticket() {
  const data = Route.useLoaderData()
  return (
    <>
      {data.kind === "ticket" ? (
        <TicketClient token={data.token} initial={data.ticket} brand={data.brand} />
      ) : (
        <main className="public-page">
          <PublicBrand brand={data.brand} />
          <h1>{data.title}</h1>
          <p>{data.message}</p>
        </main>
      )}
      <LegalFooter {...data.footer} />
    </>
  )
}
