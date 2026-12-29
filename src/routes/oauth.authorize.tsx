import { createFileRoute } from "@tanstack/react-router"
import { createServerOnlyFn } from "@tanstack/react-start"
import { connectAppData } from "../server/connect-app"
import { ConnectApp, ConnectAppProblem } from "@/modules/auth/ui/connect-app"
import { SecondFactorRequired, SignIn } from "@/modules/auth/ui/sign-in-entry"

const readPage = createServerOnlyFn(connectAppData)
export const Route = createFileRoute("/oauth/authorize")({
  loader: () => readPage(),
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData?.title }, { name: "referrer", content: "no-referrer" }, { name: "robots", content: "noindex, nofollow" }],
  }),
  headers: () => ({ "Referrer-Policy": "no-referrer" }),
  staleTime: Infinity,
  preload: false,
  component: Page,
})

function Page() {
  const { page } = Route.useLoaderData()
  if (page.kind === "problem") return <ConnectAppProblem {...page.props} />
  if (page.kind === "signIn") return <SignIn {...page.props} />
  if (page.kind === "secondFactor") return <SecondFactorRequired {...page.props} />
  return <ConnectApp {...page.props} />
}
