// MCP endpoint (Streamable HTTP, JSON answers, no sessions; protocol
// revisions 2024-11-05 to 2026-07-28, modules/mcp/mcp-protocol.ts). Personal API
// tokens and the access of connected apps (#1862, modules/auth/oauth.ts) sign in here,
// never the browser session: a site the person visits cannot use it, and
// every call carries the token's own rights.
import { z } from "zod";
import type { JsonValue } from "@/modules/shared/json-value";
import { after } from "@/modules/platform/http-context";
import { currentRequestId, serverError } from "@/modules/platform/request-context";
import { refuseWhileReadOnly } from "@/modules/auth/auth";
import { appUrl } from "@/modules/platform/app-url";
import { HttpError } from "@/modules/platform/http-error";
import { identityFromApiToken } from "@/modules/auth/api-tokens";
import { recordOpsEvent } from "@/modules/platform/ops-events";
import { withRequestLocale } from "@/modules/platform/content-locale";
import { englishMessage } from "@/modules/i18n/i18n-errors";
import { dispatchPush } from "@/modules/notifications/push";
import { mcpChanges, mcpExchange, mcpLacksWrite } from "@/modules/mcp/mcp";
import { appIdentity, challenge } from "@/modules/auth/oauth";
import { MCP_MAX_BODY } from "@/modules/mcp/mcp-files";
import { blockedRequest } from "@/modules/auth/security-events";

// upload_file's base64 content counts towards it (modules/mcp/mcp-files.ts).
const MAX_BODY = MCP_MAX_BODY;
// Per person and minute; AI clients call tools in quick bursts.
const PER_MINUTE = 120;
const calls = new Map<string, number[]>();
function limited(userId: string) {
  const now = Date.now(),
    recent = (calls.get(userId) || []).filter((at) => now - at < 60_000);
  recent.push(now);
  calls.set(userId, recent);
  if (calls.size > 10_000)
    for (const [key, times] of calls) if (!times.some((at) => now - at < 60_000)) calls.delete(key);
  return recent.length > PER_MINUTE;
}

const reply = (status: number, body?: JsonValue, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body !== undefined && { "Content-Type": "application/json" }),
      "Cache-Control": "no-store",
      ...headers,
    },
  });
const rpcError = (status: number, code: number, message: string, headers?: Record<string, string>) =>
  reply(status, { jsonrpc: "2.0", id: null, error: { code, message } }, headers);

// The call's id, so an answer made before the protocol layer still names it.
const callId = z.object({ id: z.union([z.string(), z.number()]) });
function requestId(input: JsonValue) {
  const read = callId.safeParse(input);
  return read.success ? read.data.id : null;
}

async function readBody(req: Request) {
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY) throw new HttpError(413, "Request too large.");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader)
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new HttpError(413, "Request too large.");
      }
      chunks.push(value);
    }
  return Buffer.concat(chunks).toString("utf8");
}

async function handlePOST(req: Request) {
  // Browsers send an Origin; only Flowplan's own is accepted (DNS rebinding):
  // 403, as every revision since 2025-11-25 requires.
  const origin = req.headers.get("origin");
  if (origin && origin !== new URL(appUrl()).origin) return rpcError(403, -32000, "Origin not allowed.");
  // Blocked addresses (Administration → Sicherheit) count as signed out, as
  // on every other route.
  const authorization = req.headers.get("authorization");
  const user = (await blockedRequest(req.headers)) ? null : ((await identityFromApiToken(authorization)) ?? (await appIdentity(authorization)));
  // An app that can sign people in finds out where from the header.
  if (!user || user.demo)
    return rpcError(401, -32001, "Sign in to K-Note, or send a personal K-Note API token (Authorization: Bearer fp_…).", {
      "WWW-Authenticate": await challenge(authorization ? "invalid_token" : undefined),
    });
  if (limited(user.id)) {
    recordOpsEvent("rate_limited");
    return rpcError(429, -32000, "Too many requests. Please wait a minute.", { "Retry-After": "60" });
  }
  let input: JsonValue;
  try {
    input = JSON.parse(await readBody(req));
  } catch (e) {
    if (e instanceof HttpError) return rpcError(e.status, -32600, e.message);
    return rpcError(400, -32700, "Parse error.");
  }
  // Batches were removed from the protocol (2025-06-18).
  if (Array.isArray(input)) return rpcError(400, -32600, "Batch requests are not supported.");
  // "Nur lesen" was chosen: the app may ask the person again (RFC 6750 §3.1).
  if (user.connectedApp && mcpLacksWrite(user, input))
    return reply(
      403,
      { jsonrpc: "2.0", id: requestId(input), error: { code: -32001, message: "This connection may only read. Connect K-Note again and choose “Read and write” to change content." } },
      { "WWW-Authenticate": await challenge("insufficient_scope") },
    );
  try {
    // Write tools not while the instance moves (423, like /api/command).
    if (mcpChanges(input)) await refuseWhileReadOnly(req);
    const { status, body } = await mcpExchange(user, input, req.headers);
    after(dispatchPush);
    return body ? reply(status, body) : reply(202);
  } catch (e) {
    if (e instanceof HttpError) return rpcError(e.status, -32000, englishMessage(e.message));
    console.error("MCP request failed", e);
    return rpcError(serverError(e), -32603, `Internal error.${currentRequestId() ? ` Request id: ${currentRequestId()}` : ""}`);
  }
}

export const POST = withRequestLocale(handlePOST);
// No server-sent stream and no sessions: every answer comes with its POST.
const notAllowed = async () => reply(405, undefined, { Allow: "POST" });
export const GET = notAllowed;
export const DELETE = notAllowed;
