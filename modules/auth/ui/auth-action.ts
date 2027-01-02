import type { AuthenticationResponseJSON } from "@simplewebauthn/browser";
import { z } from "zod/mini";
import { tr } from "@/modules/i18n/locale-tag";
import { jsonPost, serverJson, unreachableText } from "@/modules/platform/server-fetch";
import type { Translate } from "@/modules/shared/error-kinds";
import { redactSecrets } from "@/modules/platform/redact";

export class AuthNotice extends Error {}

const requestFailed = () => tr("Anfrage fehlgeschlagen", "Request failed");

export function authMessage(cause: unknown) {
  return cause instanceof AuthNotice && cause.message ? cause.message : requestFailed();
}

const sensitive = new Set(["password", "current", "next", "passphrase", "code", "token", "request", "device", "key", "setup", "invite", "join", "privateKey", "accessKeyId", "secretAccessKey"]);

function echoesSecret<Fields>(message: string, fields: Fields): boolean {
  if (!(fields instanceof Object)) return false;
  return Object.entries(fields).some(([name, value]) => {
    if (name === "confirm" || name === "target") return echoesSecret(message, value);
    return sensitive.has(name) && !!value && message.includes(String(value));
  });
}

export function authRefusal<Fields>(status: number, message?: string, fields?: Fields, secret?: string) {
  if (status < 400 || status >= 500 || !message?.trim() || (secret && message.includes(secret)) || echoesSecret(message, fields)) return requestFailed();
  const detail = message.replaceAll("•••@", "•••");
  if (/https?:\/\/|\S+@\S+|[?&#](?:invite|share|code|token|key)=|(?:password|secret|token|passphrase|code)\s*[:=]|\bbearer\s|fpscim_/i.test(detail)) return requestFailed();
  return redactSecrets(message) === message ? message : requestFailed();
}

type AuthBody = Record<string, unknown> | AuthenticationResponseJSON;

// Keep request secrets out of refusals, including nested restore credentials.
export async function authJson<T extends object>(t: Translate, url: string, body?: AuthBody, init?: RequestInit, secret?: string) {
  try {
    return await serverJson<T>(t, url, { ...jsonPost(body), ...init });
  } catch (error) {
    if (error instanceof TypeError) throw new AuthNotice(unreachableText(t));
    if (!(error instanceof Error && "status" in error)) throw error;
    const status = z.number().safeParse(error.status).data;
    if (status === undefined) throw error;
    const message = status >= 500
      ? t(`Fehler auf dem Server (${status}). Versuch es gleich noch einmal.`, `Server error (${status}). Try again in a moment.`)
      : authRefusal(status, error.message, body, secret);
    const data = "data" in error ? error.data : null;
    const needsKey = data instanceof Object && "needsKey" in data && data.needsKey === true;
    throw Object.assign(new AuthNotice(message), { needsKey, status });
  }
}

export function authAction<Args extends unknown[], Result>(action: (...args: Args) => Promise<Result>, onError: (message: string) => void) {
  return (...args: Args) => {
    try {
      action(...args).catch((cause) => onError(authMessage(cause)));
    } catch (cause) {
      onError(authMessage(cause));
    }
  };
}
