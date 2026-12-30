// Stored AI settings: the instance's (Administration → KI) and each
// person's (Settings → KI). API keys are kept only sealed (modules/platform/secrets.ts)
// in their own columns, are written but never read back by any view, and
// are deleted whenever the provider's kind or address changes – a stored
// key can never be sent to another host. Of several saved providers (#1912)
// the active one is here; the others: modules/ai/saved-providers.ts.
//
// Environment variables are the defaults until an administrator saves:
//   FLOWPLAN_AI=on                      master switch
//   FLOWPLAN_AI_PROVIDER=ollama|openai|anthropic|gemini
//   FLOWPLAN_AI_BASE_URL / OLLAMA_URL   address of the provider
//   FLOWPLAN_AI_MODEL, FLOWPLAN_AI_EMBEDDING_MODEL
//   FLOWPLAN_AI_REASONING_EFFORT        OpenAI-compatible only: reasoning_effort
//                                       of every chat request (none, low, …)
//   FLOWPLAN_AI_API_KEY / _FILE         never stored; used only while the
//                                       provider equals the one from the environment
//   FLOWPLAN_AI_ACCESS=everyone|selected, FLOWPLAN_AI_GUESTS=on,
//   FLOWPLAN_AI_USER_PROVIDERS=on, FLOWPLAN_AI_FEATURES=write,summarize,…
//   FLOWPLAN_AI_SEMANTIC_SEARCH=on      semantic search ("ask") with the
//                                       instance's embedding model
//   FLOWPLAN_AI_DEVICE=off              no on-device AI in the apps (Apple's
//                                       model; on unless switched off)
//   FLOWPLAN_AI_TOKENS=off              API tokens never reach AI and
//                                       transcription, even with the
//                                       "KI und Transkription" permission
//   FLOWPLAN_AI_INSTRUCTIONS / _FILE    custom instructions added to every
//                                       request with the instance's provider
//                                       (#1457, modules/ai/instructions.ts)
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import type { JsonMembers } from "@/modules/shared/json-value";
import { HttpError } from "@/modules/platform/http-error";
import { and, count, eq, isNull, sql } from "drizzle-orm";
import { audit, lockFor } from "@/modules/platform/db";
import { orm } from "@/modules/platform/orm";
import { aiInstanceTable } from "@/modules/platform/db-schema/ai-instance";
import { aiUserPolicyTable } from "./db-schema/ai-user-policy";
import { aiUserSettingsTable } from "@/modules/platform/db-schema/ai-user-settings";
import { usersTable } from "@/modules/platform/db-schema/users";
import { requireAdmin } from "@/modules/workspaces/permissions";
import type { Identity } from "@/modules/shared/types";
import { AI_DEFAULTS, DEVICE_AI_MODES, FEATURE_DEFAULTS, withoutDerivedFeatures, type AiFeature, type AiProviderKind } from "@/modules/shared/features";
import { keyHint, openSecret, sealSecret, secretsKeySource } from "@/modules/platform/secrets";
import { userAiKeyAad } from "@/modules/platform/sealed-values";
import { checkAiUrl } from "./transport";
import { aiFeatureFlags, aiProviderSchema, parseUser, userAiSettings, userRow, userSchema, type AiProviderSettings, type AiRow, type AiUserSettings } from "@/modules/instance/ai-user-settings";
import { AI_CURRENCIES, aiInstanceSchema, aiInstructionsSchema, aiPriceSchema, envInstructions, envProvider, instanceAiSettings, instanceRow, parseInstance, type AiInstanceSettings, type AiPrice } from "@/modules/instance/ai-instance-settings";
import { aiSavedProvidersTable } from "@/modules/platform/db-schema/ai-saved-providers";

export { aiFeatureFlags, aiProviderSchema, userAiSettings, type AiProviderSettings, type AiRow, type AiUserSettings };
// The instance settings read: modules/instance/ai-instance-settings.ts.
export { AI_CURRENCIES, aiInstanceSchema, aiInstructionsSchema, aiPriceSchema, instanceAiSettings, type AiInstanceSettings, type AiPrice };

// The cost of tokens of a model with its price per million tokens; null
// without a price. Model names compare ignoring case and the "models/" prefix.
export const priceKey = (model: string) => model.trim().toLowerCase().replace(/^models\//, "");
export function costOf(prices: AiPrice[], model: string, tokensIn: number, tokensOut: number): number | null {
  const key = priceKey(model);
  const price = key ? prices.find((p) => priceKey(p.model) === key) : undefined;
  return price ? (tokensIn / 1e6) * price.input + (tokensOut / 1e6) * price.output : null;
}
// How capable a model counts: its price for a million tokens in and out,
// -1 without one (unpriced below priced).
export const priceRank = (prices: AiPrice[], model: string) => costOf(prices, model, 1e6, 1e6) ?? -1;

// API keys go into HTTP headers: printable ASCII only, no spaces.
export const apiKeySchema = z.string().trim().min(8).max(1000).regex(/^[\x21-\x7e]+$/, "Ungültiger API-Schlüssel.");
type Endpoint = Pick<AiProviderSettings, "kind" | "baseUrl">;
export const sameEndpoint = (a: Endpoint, b: Endpoint) =>
  a.kind === b.kind && normalizeUrl(a.kind, a.baseUrl) === normalizeUrl(b.kind, b.baseUrl);
export const normalizeUrl = (kind: AiProviderKind, url: string) => (url.trim() || AI_DEFAULTS[kind].baseUrl).replace(/\/+$/, "").toLowerCase();

// ---- Environment ----

function envKey(): string {
  let key = process.env.FLOWPLAN_AI_API_KEY?.trim() || "";
  const file = process.env.FLOWPLAN_AI_API_KEY_FILE?.trim();
  if (!key && file)
    try {
      key = readFileSync(file, "utf8").trim();
    } catch {
      console.error("FLOWPLAN_AI_API_KEY_FILE kann nicht gelesen werden.");
    }
  return key;
}

// ---- Instance ----

const ai = aiInstanceTable;
// The active provider's address and its key must come from one read: another
// provider may become the active one between two (#1912).
export async function instanceAi() {
  const row = (await instanceRow()) ?? null;
  const settings = parseInstance(row);
  return { row, settings, key: keyOfInstance(row, settings.provider) };
}
export const featureAllowed = (settings: AiInstanceSettings, feature: AiFeature) => settings.features[feature] !== false;
// The feature switches as saved (without those that only follow another).
function storedFeatures(config: string | undefined): object | undefined {
  try {
    const saved: z.JSONType = JSON.parse(config || "{}");
    if (!z.util.isObject(saved)) return undefined;
    const features = saved.features;
    return z.util.isObject(features) || Array.isArray(features) ? features : undefined;
  } catch {
    return undefined;
  }
}

// The instance key: stored (sealed) or from the environment while the
// provider is the environment's one.
export type AiKey = { key: string; source: "stored" | "env" | null; unreadable: boolean };
export const instanceKey = async (): Promise<AiKey> => (await instanceAi()).key;
export const INSTANCE_KEY_AAD = "ai-key:instance";
function keyOfInstance(row: AiRow | null, provider: AiProviderSettings | null): AiKey {
  if (row?.key_cipher) {
    try {
      return { key: openSecret(row.key_cipher, INSTANCE_KEY_AAD), source: "stored", unreadable: false };
    } catch {
      return { key: "", source: "stored", unreadable: true };
    }
  }
  const key = provider ? envKeyFor(provider) : "";
  return { key, source: key ? "env" : null, unreadable: false };
}
// The key from the environment, for exactly the environment's provider.
export function envKeyFor(provider: Endpoint): string {
  const env = envProvider();
  return env && sameEndpoint(provider, env) ? envKey() : "";
}

// `entry`: the active provider's id and name among the saved ones.
export type ActiveEntry = { id: string | null; name: string };
export const entryOf = (row: AiRow | null | undefined): ActiveEntry => ({ id: row?.provider_id ?? null, name: row?.provider_name ?? "" });
// What a row stores as its config: settings as parsed, or as saved with only
// the provider replaced (modules/ai/saved-providers.ts switchProvider).
export type StoredAiSettings = Pick<AiUserSettings, "provider"> & JsonMembers;
export async function saveInstanceRow(config: StoredAiSettings, keyCipher: string | null, hint: string, entry: ActiveEntry) {
  await orm
    .insert(ai)
    .values({ id: 1, config: JSON.stringify(config), key_cipher: keyCipher, key_hint: hint, provider_id: entry.id, provider_name: entry.name, updated_at: Date.now() })
    .onConflictDoUpdate({
      target: ai.id,
      set: {
        config: sql`excluded.config`,
        key_cipher: sql`excluded.key_cipher`,
        key_hint: sql`excluded.key_hint`,
        provider_id: sql`excluded.provider_id`,
        provider_name: sql`excluded.provider_name`,
        updated_at: sql`excluded.updated_at`,
      },
    });
}

// ---- The active provider among the saved ones (#1912) ----

// (The message of tooManyProviders names it.)
export const MAX_AI_PROVIDERS = 10;
export const aiProviderName = z.string().trim().max(80);
// A provider's state as a short hash: a form sends back the one it was
// loaded with, so saving after somebody else changed or switched the
// provider is refused instead of overwriting it.
export const providerRev = (id: string | null, name: string, provider: AiProviderSettings | null, cipher: string | null | undefined) =>
  createHash("sha256").update(JSON.stringify([id, name, provider, cipher ?? null])).digest("hex").slice(0, 16);
export const activeRev = (row: AiRow | null | undefined, provider: AiProviderSettings | null) => providerRev(row?.provider_id ?? null, row?.provider_name ?? "", provider, row?.key_cipher);
export const AI_PROVIDER_CHANGED = "Der KI-Anbieter wurde inzwischen geändert. Bitte lade die Einstellungen neu und versuche es noch einmal.";
// Every change of a person's (or the instance's) providers and of the row the
// active one is in: one after the other. Inside the command's transaction.
export const lockAiProviders = (userId: string | null) => lockFor(`ai-providers:${userId ?? "instance"}`);
export async function savedCount(userId: string | null) {
  const sp = aiSavedProvidersTable;
  const [row] = await orm
    .select({ n: count() })
    .from(sp)
    .where(userId === null ? isNull(sp.user_id) : eq(sp.user_id, userId));
  return Number(row?.n ?? 0);
}
export const tooManyProviders = () => new HttpError(400, "Es lassen sich höchstens 10 KI-Anbieter speichern.");
// The key after a save: a new one sealed (only with a provider), null
// removes it, absent keeps it; another kind or address drops the stored key,
// so a key never goes to another host.
function nextKey(row: Pick<AiRow, "key_cipher" | "key_hint"> | null, apiKey: string | null | undefined, same: boolean, after: AiProviderSettings | null, aad: string) {
  if (apiKey != null) {
    if (!after) throw new HttpError(400, "Bitte zuerst einen KI-Anbieter wählen.");
    return { cipher: sealSecret(apiKey, aad), hint: keyHint(apiKey), change: "replaced" as const };
  }
  if ((!!row?.key_cipher && !same) || apiKey === null) return { cipher: null, hint: "", change: "removed" as const };
  return { cipher: row?.key_cipher ?? null, hint: row?.key_hint ?? "", change: "kept" as const };
}
// The key and the name after a change of the active provider: the key stays
// only for exactly its kind and address; so does a name nobody gave anew.
async function changeActive(userId: string | null, row: AiRow | null, current: AiProviderSettings | null, next: AiProviderSettings | null, change: { apiKey?: string | null; name?: string }, aad: string) {
  if (!current && next && (await savedCount(userId)) >= MAX_AI_PROVIDERS) throw tooManyProviders();
  const same = !!next && !!current && sameEndpoint(next, current);
  const key = nextKey(row, change.apiKey, same, next, aad);
  const entry: ActiveEntry = !next ? { id: null, name: "" } : { id: current ? (row?.provider_id ?? null) : null, name: change.name ?? (same ? (row?.provider_name ?? "") : "") };
  return { cipher: key.cipher, hint: key.hint, entry, key: key.change };
}

const adminInput = z.object({
  settings: z.unknown().optional(),
  // A new key, null to remove it, absent to keep it.
  apiKey: apiKeySchema.nullable().optional(),
  // The active provider's name in the list, and its state as the form was
  // loaded (providerRev; absent: not checked).
  name: aiProviderName.optional(),
  rev: z.string().max(40).optional(),
});
export async function saveInstanceAi(user: Identity, raw: z.input<typeof adminInput>) {
  assertSettingsCaller(user);
  requireAdmin(user);
  const b = adminInput.parse(raw);
  await lockAiProviders(null);
  const row = (await instanceRow()) ?? null;
  const current = parseInstance(row);
  if (b.rev !== undefined && b.rev !== activeRev(row, current.provider)) throw new HttpError(409, AI_PROVIDER_CHANGED);
  const incoming = z.util.isObject(b.settings) ? b.settings : {};
  const flags = incoming.features;
  const explicit = z.util.isObject(flags) || Array.isArray(flags) ? flags : undefined;
  const stored = storedFeatures(row?.config);
  if (flags && !explicit) {
    const missing = Object.keys(FEATURE_DEFAULTS).find((id) => !stored || !(id in stored));
    if (missing) throw new TypeError(`Cannot use 'in' operator to search for '${missing}' in ${String(flags)}`);
  }
  const next = aiInstanceSchema.parse({
    ...current,
    ...incoming,
    features: withoutDerivedFeatures({ ...current.features, ...explicit }, stored, explicit),
  });
  if (next.provider?.baseUrl) checkAiUrl(next.provider.baseUrl, true);
  // Another kind or address: the stored key is gone.
  const { cipher, hint, entry, key } = await changeActive(null, row, current.provider, next.provider, b, INSTANCE_KEY_AAD);
  await saveInstanceRow(next, cipher, hint, entry);
  await audit(user.id, "admin.ai", "instance", JSON.stringify({ enabled: next.enabled, device: next.device, provider: next.provider?.kind || null, instructions: next.instructions === current.instructions ? "kept" : next.instructions ? "changed" : "removed", key }));
  return await adminAiView();
}

// Who may use AI when access is "selected".
export async function setUserAiPolicy(user: Identity, raw: { userId?: string; allowed?: boolean }) {
  assertSettingsCaller(user);
  requireAdmin(user);
  const b = z.object({ userId: z.uuid().or(z.string().min(1).max(100)), allowed: z.boolean() }).parse(raw);
  if (!(await orm.select({ one: sql`1` }).from(usersTable).where(eq(usersTable.id, b.userId)).limit(1)).length) throw new HttpError(404, "Benutzer nicht gefunden.");
  await orm
    .insert(aiUserPolicyTable)
    .values({ user_id: b.userId, allowed: b.allowed ? 1 : 0 })
    .onConflictDoUpdate({ target: aiUserPolicyTable.user_id, set: { allowed: sql`excluded.allowed` } });
  await audit(user.id, "admin.aiUser", b.userId, b.allowed ? "allowed" : "denied");
  return { ok: true, allowed: await aiAllowedUsers() };
}
export const aiAllowedUsers = async () => (await orm.select({ user_id: aiUserPolicyTable.user_id }).from(aiUserPolicyTable).where(eq(aiUserPolicyTable.allowed, 1))).map((r) => r.user_id);
export async function userAllowedByPolicy(userId: string, settings?: Awaited<ReturnType<typeof instanceAiSettings>>) {
  if (settings === undefined) settings = await instanceAiSettings();
  if (settings.access === "everyone") return true;
  return (await orm.select({ one: sql`1` }).from(aiUserPolicyTable).where(and(eq(aiUserPolicyTable.user_id, userId), eq(aiUserPolicyTable.allowed, 1))).limit(1)).length > 0;
}

// What the administration sees: never the key, only whether one is there.
export async function adminAiView() {
  const { settings, row, key } = await instanceAi();
  const env = envProvider();
  let secrets: string = "file";
  try {
    secrets = secretsKeySource();
  } catch {}
  return {
    settings,
    key: { stored: !!row?.key_cipher, hint: row?.key_cipher ? row.key_hint : "", fromEnv: key.source === "env", unreadable: key.unreadable },
    env: { provider: env ? { kind: env.kind, baseUrl: env.baseUrl } : null, key: !!envKey(), instructions: !!envInstructions() },
    secretsKey: secrets,
    allowedUsers: await aiAllowedUsers(),
  };
}

// ---- Per person ----

const us = aiUserSettingsTable;
// The person's settings with the key of their active provider, from one read
// (see instanceAi).
export async function userAi(userId: string) {
  const row = (await userRow(userId)) ?? null;
  return { row, settings: parseUser(row), key: keyOfUser(row, userId) };
}
function keyOfUser(row: AiRow | null, userId: string) {
  if (!row?.key_cipher) return { key: "", stored: false, unreadable: false };
  try {
    return { key: openSecret(row.key_cipher, userAiKeyAad(userId)), stored: true, unreadable: false };
  } catch {
    return { key: "", stored: true, unreadable: true };
  }
}
export async function saveUserRow(userId: string, settings: StoredAiSettings, cipher: string | null, hint: string, entry: ActiveEntry) {
  await orm
    .insert(us)
    .values({ user_id: userId, config: JSON.stringify(settings), key_cipher: cipher, key_hint: hint, provider_id: entry.id, provider_name: entry.name, updated_at: Date.now() })
    .onConflictDoUpdate({
      target: us.user_id,
      set: {
        config: sql`excluded.config`,
        key_cipher: sql`excluded.key_cipher`,
        key_hint: sql`excluded.key_hint`,
        provider_id: sql`excluded.provider_id`,
        provider_name: sql`excluded.provider_name`,
        updated_at: sql`excluded.updated_at`,
      },
    });
}

// AI settings are changed only in a signed-in browser session: never with
// an API token, never in a demo.
export function assertSettingsCaller(user: Identity) {
  if (user.apiScope) throw new HttpError(403, "Mit einem API-Token nicht erlaubt.");
  if (user.demo) throw new HttpError(403, "In der Demo nicht verfügbar. Registriere dich, um das zu nutzen.");
}

export const userAiPrefsInput = z.object({
  enabled: z.boolean().optional(),
  features: aiFeatureFlags.optional(),
  source: z.enum(["instance", "user"]).optional(),
  scope: z.enum(["all", "selected"]).optional(),
  device: z.enum(DEVICE_AI_MODES).optional(),
  // The personal model choice (#538): one of the allowed models; '' or
  // null: the default again.
  instanceModel: z.string().trim().max(200).nullable().optional(),
  // The person's own instructions (#1457); '' removes them.
  instructions: aiInstructionsSchema.optional(),
});
// The person's preferences over what is stored; fields left out keep their value.
export async function storeUserAiPrefs(userId: string, prefs: z.infer<typeof userAiPrefsInput>) {
  await lockAiProviders(userId);
  const row = (await userRow(userId)) ?? null;
  const current = parseUser(row);
  const next = userSchema.parse({
    ...current,
    ...Object.fromEntries(Object.entries(prefs).filter(([, v]) => v !== undefined)),
    features: withoutDerivedFeatures({ ...current.features, ...prefs.features }, storedFeatures(row?.config), prefs.features),
  });
  await saveUserRow(userId, next, row?.key_cipher ?? null, row?.key_hint ?? "", entryOf(row));
}

const providerInput = z.object({
  provider: aiProviderSchema.nullable(),
  apiKey: apiKeySchema.nullable().optional(),
  // As in adminInput.
  name: aiProviderName.optional(),
  rev: z.string().max(40).optional(),
});
// The person's own provider (only when the administration allows it).
// Removing it is always possible.
export async function saveUserAiProvider(user: Identity, raw: Partial<z.input<typeof providerInput>>) {
  assertSettingsCaller(user);
  const b = providerInput.parse(raw);
  await lockAiProviders(user.id);
  const row = (await userRow(user.id)) ?? null;
  const current = parseUser(row);
  if (b.rev !== undefined && b.rev !== activeRev(row, current.provider)) throw new HttpError(409, AI_PROVIDER_CHANGED);
  if (b.provider && !(await instanceAiSettings()).userProviders)
    throw new HttpError(403, "Eigene KI-Anbieter sind auf dieser Instanz nicht erlaubt.");
  // Own providers are only reached through public https addresses.
  if (b.provider) checkAiUrl(b.provider.baseUrl || AI_DEFAULTS[b.provider.kind].baseUrl, false);
  const { cipher, hint, entry, key } = await changeActive(user.id, row, current.provider, b.provider, b, userAiKeyAad(user.id));
  const next = { ...current, provider: b.provider, ...(!b.provider && { source: "instance" as const }) };
  await saveUserRow(user.id, next, cipher, hint, entry);
  await audit(user.id, "ai.provider", user.id, JSON.stringify({ provider: b.provider?.kind || null, key }));
  return { ok: true };
}

export async function userKeyInfo(userId: string) {
  const { row, key } = await userAi(userId);
  return { stored: !!row?.key_cipher, hint: row?.key_cipher ? row.key_hint : "", unreadable: key.unreadable };
}
