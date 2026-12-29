// Personal API tokens for scripts, n8n or Home Assistant. A request with
// "Authorization: Bearer fp_…" acts as the person who created the token,
// with their rights; read tokens only answer GET requests. Clipper tokens
// (the browser extension, modules/capture/clipper.ts) only reach the clipper endpoints:
// everywhere else they count as no token at all. Only a hash is stored,
// the token is shown once.
//
// "KI und Transkription" (#199, column `ai`): only a token created with this
// permission reaches the AI features, transcription and meeting notes – off
// unless chosen, and the administration can switch it off for the whole
// instance (Administration → KI, `tokens`). Such requests count against
// the same AI limits as the interface.
//
// "Marketplace-Prüfung" (column `marketplace_check`): the token may run the
// import check of marketplace packages (POST /api/marketplace/check,
// modules/marketplace/marketplace-check.ts) – also a read token, because the check never
// keeps anything. It never imports for real. Off unless chosen.
//
// Apps that connect by signing in (#1862, modules/auth/oauth.ts) have a row here too,
// with their app in oauth_connections. They are listed on their own and are
// no personal token: their token_hash is no hash, so none matches it.
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { and, count as countRows, desc, eq, isNull, lt, or, sql as dsql } from "drizzle-orm";
import { id, lockFor, one } from "@/modules/platform/db";
import { orm, changes } from "@/modules/platform/orm";
import { apiTokensTable } from "@/modules/platform/db-schema/api-tokens";
import { db } from "@/modules/platform/db-driver";
import { connectionWorks } from "./oauth-address";
import { securityEvent } from "./security-events";
import { HttpError } from "@/modules/platform/http-error";
import type { Identity, User } from "@/modules/shared/types";

export type ApiScope = "read" | "write" | "clipper";
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const MAX_TOKENS = 20;
const PERSONAL = dsql`NOT EXISTS(SELECT 1 FROM oauth_connections c WHERE c.token_id=api_tokens.id)`;

const createTokenInput = z.object({
  name: z.string().trim().min(1).max(80),
  scope: z.enum(["read", "write", "clipper"]),
  days: z.number().int().min(1).max(3650).nullable().optional(),
  // The "KI und Transkription" permission (never for clipper tokens).
  ai: z.boolean().optional(),
  // The "Marketplace-Prüfung" permission (never for clipper tokens).
  marketplaceCheck: z.boolean().optional(),
});
const tokenIdInput = z.string();

// Synchronous until command() (modules/api/api.ts, "token.create"/"token.revoke")
// is asynchronous: its SQL is plain, so on Postgres it goes through the
// transitional bridge of modules/platform/db.ts (docs/architecture/database.md).
export async function createApiToken(user: Identity, input: Parameters<typeof createTokenInput.parse>[0]) {
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar.");
  if (user.apiScope) throw new HttpError(403, "API-Tokens können keine weiteren Tokens erstellen.");
  const b = createTokenInput.parse(input);
  // In the command's transaction: a person's new tokens are counted one at a time.
  await lockFor(`api-tokens:${user.id}`);
  const t = apiTokensTable;
  const count = Number((await orm.select({ n: countRows() }).from(t).where(and(eq(t.user_id, user.id), PERSONAL)))[0]?.n || 0);
  if (count >= MAX_TOKENS) throw new HttpError(409, `Höchstens ${MAX_TOKENS} Tokens pro Person.`);
  const token = `fp_${randomBytes(30).toString("base64url")}`;
  const tokenId = id();
  await orm.insert(t).values({
    id: tokenId,
    user_id: user.id,
    name: b.name,
    scope: b.scope,
    token_hash: hashToken(token),
    prefix: token.slice(0, 10),
    created_at: Date.now(),
    expires_at: b.days ? Date.now() + b.days * 86400_000 : null,
    ai: b.ai && b.scope !== "clipper" ? 1 : 0,
    marketplace_check: b.marketplaceCheck && b.scope !== "clipper" ? 1 : 0,
  });
  const extras = `${b.ai && b.scope !== "clipper" ? "+ai" : ""}${b.marketplaceCheck && b.scope !== "clipper" ? "+marketplace-check" : ""}`;
  securityEvent("account.token_created", { actorId: user.id, detail: `${b.scope}${extras} ${token.slice(0, 10)} ${b.name}` });
  return { id: tokenId, token };
}

export async function listApiTokens(user: Identity) {
  const t = apiTokensTable;
  return await orm
    .select({
      id: t.id,
      name: t.name,
      scope: t.scope,
      prefix: t.prefix,
      created_at: t.created_at,
      last_used_at: t.last_used_at,
      expires_at: t.expires_at,
      ai: t.ai,
      marketplace_check: t.marketplace_check,
    })
    .from(t)
    .where(and(eq(t.user_id, user.id), PERSONAL))
    .orderBy(desc(t.created_at));
}

// A personal token, or a connected app ("Trennen").
export async function revokeApiToken(user: Identity, tokenId: Parameters<typeof tokenIdInput.parse>[0]) {
  if (user.apiScope) throw new HttpError(403, "API-Tokens können keine Tokens widerrufen.");
  const t = apiTokensTable;
  const which = tokenIdInput.parse(tokenId);
  const app = await connectedAppOf(which);
  if (await changes(orm.delete(t).where(and(eq(t.id, which), eq(t.user_id, user.id)))))
    securityEvent(app ? "account.app_disconnected" : "account.token_revoked", { actorId: user.id, ...(app && { detail: app.name }) });
}
export const connectedAppOf = async (tokenId: string) =>
  await one<{ name: string }>("SELECT t.name FROM api_tokens t JOIN oauth_connections c ON c.token_id=t.id WHERE t.id=?", tokenId);

// The identity behind a bearer token, or null. Clipper tokens are only
// accepted where the caller asks for them (the clipper endpoints).
export async function identityFromApiToken(header: string | null, options: { clipper?: boolean } = {}): Promise<Identity | null> {
  const match = header?.match(/^Bearer\s+(fp_[A-Za-z0-9_-]{20,80})$/);
  if (!match) return null;
  const row = await tokenRow("token_hash", hashToken(match[1]));
  if (!row || (row.scope === "clipper" && !options.clipper)) return null;
  await noteTokenUse(row.token_id);
  return identityOf(row);
}
// Last use for the overview, at most once a minute.
export async function noteTokenUse(tokenId: string, now = Date.now()) {
  const t = apiTokensTable;
  await orm.update(t).set({ last_used_at: now }).where(and(eq(t.id, tokenId), or(isNull(t.last_used_at), lt(t.last_used_at, now - 60_000))));
}

// The identity of a token by its id: for what was made with it and acts
// later (#1751, modules/mcp/mcp-upload-links.ts), and for a connected app's access
// (modules/auth/oauth.ts); null once it is revoked or expired, and for an app while
// connecting apps is switched off.
export async function apiTokenIdentity(tokenId: string, now = Date.now()): Promise<Identity | null> {
  const row = await tokenRow("id", tokenId, now);
  if (row?.app_resource && !(await connectionWorks(row.app_resource))) return null;
  return row && row.scope !== "clipper" ? identityOf(row) : null;
}

type TokenRow = User & { token_id: string; scope: ApiScope; last_used_at: number | null; token_ai: number; token_marketplace_check: number; app_resource: string | null };
// Raw: a whole-row read of users (u.*) that becomes the Identity.
const tokenRow = (by: "token_hash" | "id", value: string, now = Date.now()) =>
  db.one<TokenRow>(
    `SELECT u.*,t.id token_id,t.scope,t.last_used_at,t.ai token_ai,t.marketplace_check token_marketplace_check,c.resource app_resource
     FROM api_tokens t JOIN users u ON u.id=t.user_id LEFT JOIN oauth_connections c ON c.token_id=t.id
     WHERE t.${by}=? AND (t.expires_at IS NULL OR t.expires_at>?) AND u.disabled=0 AND u.demo_until IS NULL`,
    value,
    now,
  );

function identityOf(row: TokenRow): Identity {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    disabled: row.disabled,
    created_at: row.created_at,
    avatar: row.avatar,
    demo_until: null,
    demo: false,
    // Groups come from the identity provider at sign-in; tokens carry none,
    // so they never get administration rights.
    groups: [],
    isAdmin: false,
    apiScope: row.scope,
    apiTokenId: row.token_id,
    ...(!!row.app_resource && { connectedApp: true }),
    ...(row.token_ai && row.scope !== "clipper" && { apiAi: true }),
    ...(!!row.token_marketplace_check && row.scope !== "clipper" && { apiMarketplaceCheck: true }),
  };
}
