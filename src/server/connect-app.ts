import { brandedTitle } from "@/modules/publishing/branding"
import { getRequest } from "@tanstack/react-start/server"
import { sessionIdentityFromRequest } from "@/modules/auth/auth"
import { authFrame } from "@/modules/auth/auth-frame"
import { serverT } from "@/modules/auth/i18n-server"
import { loginOptions } from "@/modules/auth/local-auth"
import { checkRequest, connectedAppsOn, requestFields } from "@/modules/auth/oauth"
import { readOnlyState } from "@/modules/instance/instance-read-only"
import { appUrl } from "@/modules/platform/app-url"
import { clientAddress } from "@/modules/platform/client-address"
import { headers } from "@/modules/platform/http-context"

// Where ChatGPT and other AI apps send people to connect K-Note (#1862,
// modules/auth/oauth.ts): signing in first, on this same address, then the
// consent. Only the browser's session counts, and nothing about the app is
// looked up before that. This page never redirects: whatever is wrong is said
// here.
async function page() {
  const frame = await authFrame()
  if (!(await connectedAppsOn())) return { kind: "problem" as const, props: { problem: "off" as const, ...frame } }
  const head = await headers()
  const user = await sessionIdentityFromRequest(new Request(appUrl(), { headers: new Headers(head) }))
  if (!user)
    return {
      kind: "signIn" as const,
      props: { ...frame, ...(await loginOptions(undefined, undefined, undefined, clientAddress(head))), notice: "connect" as const },
    }
  if (user.twoFactorSetup) return { kind: "secondFactor" as const, props: { name: user.name, ...frame } }
  if (user.demo) return { kind: "problem" as const, props: { problem: "demo" as const, ...frame } }
  if ((await readOnlyState()).readOnly) return { kind: "problem" as const, props: { problem: "moving" as const, ...frame } }
  // A field sent twice arrives as a list, which requestFields() refuses.
  const query = new URL(getRequest().url).searchParams
  const sent: Record<string, string | string[] | undefined> = {}
  for (const key of new Set(query.keys())) {
    const values = query.getAll(key)
    sent[key] = values.length === 1 ? values[0] : values
  }
  const raw = requestFields(sent)
  const checked = await checkRequest(raw, user)
  if (!checked.ok) return { kind: "problem" as const, props: { problem: checked.problem, detail: checked.detail, ...frame } }
  const request: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) if (value !== undefined) request[key] = value
  return {
    kind: "consent" as const,
    props: { name: checked.client.name, host: checked.host, account: { id: user.id, name: user.name, email: user.email }, request, ...frame },
  }
}

export async function connectAppData() {
  return { title: await brandedTitle((await serverT())("App verbinden", "Connect an app")), page: await page() }
}
